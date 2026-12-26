import express from 'express';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Zero-dependency Brotli/Gzip cache for fast delivery of JS/CSS/JSON (cuts Three.js transfer ~75%)
const COMPRESSIBLE_EXT = /\.(js|mjs|css|json|html|svg)$/i;
const compressedCache = new Map();

async function sendCompressed(req, res, filePath, mime, cacheControl) {
  try {
    const raw = await readFile(filePath);
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('Vary', 'Accept-Encoding');

    const accept = String(req.headers['accept-encoding'] || '');
    const cacheKey = `${filePath}:${raw.length}`;

    if (raw.length >= 1024 && /\bbr\b/.test(accept)) {
      const k = `br:${cacheKey}`;
      let buf = compressedCache.get(k);
      if (!buf) {
        buf = await brotliAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } });
        if (compressedCache.size > 64) compressedCache.clear();
        compressedCache.set(k, buf);
      }
      res.setHeader('Content-Encoding', 'br');
      return res.send(buf);
    }

    if (raw.length >= 1024 && /\bgzip\b/.test(accept)) {
      const k = `gz:${cacheKey}`;
      let buf = compressedCache.get(k);
      if (!buf) {
        buf = await gzipAsync(raw, { level: 6 });
        if (compressedCache.size > 64) compressedCache.clear();
        compressedCache.set(k, buf);
      }
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(buf);
    }

    return res.send(raw);
  } catch {
    if (!res.headersSent) res.status(404).end();
  }
}

function createCompressedStatic(dirPath, { maxAge = '1d', immutable = false } = {}) {
  const resolvedRoot = path.resolve(dirPath);
  const cc = `public, max-age=${maxAge === '7d' ? 604800 : maxAge === '1d' ? 86400 : maxAge === '1h' ? 3600 : 0}${immutable ? ', immutable' : ''}`;
  const fallback = express.static(resolvedRoot, { dotfiles: 'ignore', maxAge });

  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const relPath = decodeURIComponent(req.path || '/').replace(/^\/+/, '');
    if (!relPath || relPath.includes('..') || !COMPRESSIBLE_EXT.test(relPath)) {
      return fallback(req, res, next);
    }
    const target = path.resolve(resolvedRoot, relPath);
    if (!target.startsWith(resolvedRoot + path.sep)) return res.status(403).end();

    const ext = path.extname(target).toLowerCase();
    const mime =
      ext === '.js' || ext === '.mjs' ? 'application/javascript; charset=utf-8'
        : ext === '.css' ? 'text/css; charset=utf-8'
          : ext === '.json' ? 'application/json; charset=utf-8'
            : ext === '.svg' ? 'image/svg+xml'
              : 'text/html; charset=utf-8';

    // Keep live JSON fresh on refresh while still compressing responses
    const headerCc = ext === '.json' ? 'no-cache' : cc;
    return sendCompressed(req, res, target, mime, headerCc);
  };
}

// Safe static mounts — expose only frontend assets & compressed vendored ESM modules
app.use('/data', createCompressedStatic(path.join(__dirname, 'data'), { maxAge: '0' }));
app.use('/assets', express.static(path.join(__dirname, 'assets'), { dotfiles: 'ignore', maxAge: '7d', immutable: true }));
app.use('/vendor/three/build', createCompressedStatic(path.join(__dirname, 'node_modules/three/build'), { maxAge: '7d', immutable: true }));
app.use('/vendor/three/examples/jsm', createCompressedStatic(path.join(__dirname, 'node_modules/three/examples/jsm'), { maxAge: '7d', immutable: true }));
app.use('/vendor/gsap', createCompressedStatic(path.join(__dirname, 'node_modules/gsap'), { maxAge: '7d', immutable: true }));

function escapeAttr(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const PUBLIC_FILES = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8', true],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8', true],
  '/scene.js': ['scene.js', 'application/javascript; charset=utf-8', true],
  '/political-globe.js': ['political-globe.js', 'application/javascript; charset=utf-8', true],
  '/prism.js': ['prism.js', 'application/javascript; charset=utf-8', true],
  '/og.png': ['og.png', 'image/png', false]
};

async function serveIndexWithOg(req, res) {
  try {
    let html = await readFile(path.join(__dirname, 'index.html'), 'utf8');
    const storyId = typeof req.query.story === 'string' ? req.query.story.trim() : '';
    if (storyId && /^(s|a)-[a-z0-9-]{4,32}$/i.test(storyId)) {
      try {
        const isArchive = storyId.startsWith('a-');
        const targetFile = isArchive ? 'archive.json' : 'stories.json';
        const data = JSON.parse(await readFile(path.join(__dirname, 'data', targetFile), 'utf8'));
        const story = Array.isArray(data.stories) ? data.stories.find((s) => s.id === storyId) : null;
        if (story) {
          const title = escapeAttr(`${story.title} — SUNLINE`);
          const desc = escapeAttr((story.summary || `Verified good news from ${story.source}.`).slice(0, 180));
          html = html
            .replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`)
            .replace(/(<meta property="og:title" content=")[^"]*(")/i, `$1${title}$2`)
            .replace(/(<meta name="twitter:title" content=")[^"]*(")/i, `$1${title}$2`)
            .replace(/(<meta property="og:description" content=")[^"]*(")/i, `$1${desc}$2`)
            .replace(/(<meta name="twitter:description" content=")[^"]*(")/i, `$1${desc}$2`);
          if (story.image && /^https?:\/\//i.test(story.image)) {
            const img = escapeAttr(story.image);
            html = html
              .replace(/(<meta property="og:image" content=")[^"]*(")/i, `$1${img}$2`)
              .replace(/(<meta name="twitter:image" content=")[^"]*(")/i, `$1${img}$2`);
          }
        }
      } catch {
        // Fallback smoothly to default homepage OG tags
      }
    }
    const raw = Buffer.from(html, 'utf8');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vary', 'Accept-Encoding');
    const accept = String(req.headers['accept-encoding'] || '');
    if (/\bbr\b/.test(accept)) {
      res.setHeader('Content-Encoding', 'br');
      return res.send(await brotliAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }));
    }
    if (/\bgzip\b/.test(accept)) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(await gzipAsync(raw, { level: 6 }));
    }
    res.send(raw);
  } catch {
    res.status(500).end();
  }
}

app.get('/', serveIndexWithOg);
app.get('/index.html', serveIndexWithOg);
app.get(['/stickers', '/stickers.html'], (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'stickers.html'));
});

for (const [route, [file, mime, compressible]] of Object.entries(PUBLIC_FILES)) {
  app.get(route, (req, res) => {
    const filePath = path.join(__dirname, file);
    if (compressible) {
      return sendCompressed(req, res, filePath, mime, 'no-cache');
    }
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.type(mime).sendFile(filePath, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });
}

// Single-flight, cooldown-guarded live RSS & rankings refresh (manual + automatic every 6h)
let refreshing = false;
let lastRefreshAt = 0;
const REFRESH_COOLDOWN_MS = 15000;
const AUTO_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

async function runFeedRefresh(trigger = 'manual') {
  if (refreshing) return { ok: false, busy: true };
  refreshing = true;
  lastRefreshAt = Date.now();
  try {
    const scriptPath = path.join(__dirname, 'scripts', 'fetch-stories.mjs');
    await execFileAsync(process.execPath, [scriptPath], { cwd: __dirname, timeout: 60000 });
    compressedCache.clear();
    const refreshedAt = new Date().toISOString();
    console.log(`[SUNLINE] Feed & rankings refreshed (${trigger}) at ${refreshedAt}`);
    return { ok: true, refreshedAt };
  } catch (err) {
    console.error(`[SUNLINE] Feed refresh failed (${trigger}):`, err?.message || err);
    return { ok: false, error: 'Feed refresh failed' };
  } finally {
    refreshing = false;
  }
}

app.post('/api/refresh', async (_req, res) => {
  const now = Date.now();
  if (refreshing) {
    return res.status(429).json({ ok: false, error: 'Refresh already in progress' });
  }
  if (now - lastRefreshAt < REFRESH_COOLDOWN_MS) {
    return res.status(429).json({ ok: false, error: 'Please wait a moment before refreshing again' });
  }
  const result = await runFeedRefresh('api');
  if (!result.ok) {
    return res.status(result.busy ? 429 : 500).json(result);
  }
  return res.json(result);
});

async function checkInitialStaleness() {
  try {
    const raw = await readFile(path.join(__dirname, 'data', 'stories.json'), 'utf8');
    const data = JSON.parse(raw);
    const updatedMs = data.updated ? new Date(data.updated).getTime() : 0;
    if (!updatedMs || Date.now() - updatedMs >= AUTO_REFRESH_INTERVAL_MS) {
      await runFeedRefresh('startup-stale');
    }
  } catch {
    await runFeedRefresh('startup-missing');
  }
}

app.listen(PORT, HOST, () => {
  console.log(`SUNLINE listening on http://${HOST}:${PORT}`);
  // Check staleness shortly after boot and auto-refresh every 6 hours without delaying server startup
  setTimeout(checkInitialStaleness, 5000).unref();
  setInterval(() => runFeedRefresh('scheduled-6h'), AUTO_REFRESH_INTERVAL_MS).unref();
});
