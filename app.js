import { initSunlineScene, REGIONS } from './scene.js';

const REPO_URL = 'https://github.com/Oscar5858-sudo/sunline-1627';
const BLOCK_NEGATIVE = /\b(war|warfare|killed|kills|killing|dead|deaths?|died|fatal|murder|homicide|attack|airstrike|shooting|terror|crash|disaster|wildfire|hurricane|trump|biden|election|virus|pandemic|suicide|overdose|abuse|scam|lawsuit|indicted|arrested|bankruptcy|layoffs?|recession)\b/i;
const BLOCK_CLICKBAIT = /\b(you won't believe|shocking truth|jaw[- ]dropping|will blow your mind|doctors hate|one weird trick|what happened next|you need to see|destroys|slams|blasts|epic fail|exposed|secret revealed)\b/i;
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'yclid', 'msclkid',
  'mc_cid', 'mc_eid', 'igshid', 'ref', 'ref_src', 'ref_url', 'spm', 'mkt_tok'
]);

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const SAVED_KEY = 'sunline_saved_ids_v1';
function loadSavedIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}
function persistSavedIds(set) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify([...set]));
  } catch {}
}

const state = {
  stories: [],
  archive: [],
  rankings: null,
  rejectedSample: [],
  stats: null,
  updated: null,
  viewMode: 'live',
  era: 'All',
  category: 'All',
  region: 'All',
  countryFilter: '',
  sort: 'newest',
  search: '',
  rankScope: 'archive',
  rankSort: 'total',
  prismMode: 'signal',
  activeRegionIdx: 3,
  currentStoryId: null,
  savedIds: loadSavedIds()
};

let sceneApi = null;
let toastTimer = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showToast(msg) {
  const toast = $('#toast');
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function stripTracking(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    for (const key of [...u.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || lower.startsWith('ga_') || TRACKING_PARAMS.has(lower)) {
        u.searchParams.delete(key);
      }
    }
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

function isSafeHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function isAllCaps(title) {
  const letters = title.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 14) return false;
  return letters.replace(/[^A-Z]/g, '').length / letters.length > 0.78;
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    showToast('Copy unavailable — check permissions');
  }
}

// ── Guarded External Link Handling (works cleanly inside sandboxed iframes) ──
function openExternalSafe(url) {
  if (!isSafeHttpUrl(url)) {
    showToast('Blocked unsafe link');
    return;
  }
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) {
    copyText(url, 'Popup blocked — link copied to clipboard');
  }
}

// ── Chapter / Smooth-Scroll Nav Sync ──
function updateActiveChapter(id) {
  $$('.topnav a').forEach((a) => {
    a.classList.toggle('active', a.dataset.nav === id);
  });
  $$('.chapter-dot').forEach((dot) => {
    dot.classList.toggle('active', dot.dataset.scroll === id);
  });
}

function setupScrollSpy() {
  const sections = ['hero', 'regions', 'signal', 'feed', 'rankings', 'capabilities']
    .map((id) => document.getElementById(id))
    .filter(Boolean);

  const io = new IntersectionObserver((entries) => {
    let best = null;
    for (const entry of entries) {
      if (entry.isIntersecting && (!best || entry.intersectionRatio > best.intersectionRatio)) {
        best = entry;
      }
    }
    if (best) updateActiveChapter(best.target.id);
  }, { threshold: [0.25, 0.55] });

  sections.forEach((s) => io.observe(s));
}

function activeDataset() {
  return state.viewMode === 'archive' ? state.archive : state.stories;
}

function allItems() {
  return [...state.stories, ...state.archive];
}

// ── Region Panel Rendering ──
function countForRegion(name) {
  return activeDataset().filter((s) => s.region === name).length;
}

function renderRegions() {
  const list = $('#regionList');
  list.replaceChildren();
  REGIONS.forEach((reg, idx) => {
    const count = countForRegion(reg.name);
    const btn = el('button', 'region-row' + (idx === state.activeRegionIdx ? ' active' : ''));
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(idx === state.activeRegionIdx));
    btn.append(
      el('span', 'region-row-name', reg.label),
      el('span', 'region-row-meta', `${count} ${count === 1 ? 'story' : 'stories'}`)
    );
    btn.addEventListener('click', () => {
      state.activeRegionIdx = idx;
      if (sceneApi) sceneApi.setRegion(idx);
      renderRegions();
    });
    list.append(btn);
  });

  const active = REGIONS[state.activeRegionIdx];
  $('#regionActiveDesc').textContent = active.summary;
  $('#viewRegionFeedBtn').textContent = `Filter feed to ${active.label}`;
}

// ── Signal Prism Panel Rendering ──
function renderPrismPanel() {
  const stats = state.stats || {
    fetched: state.stories.length,
    verified: state.stories.length,
    rejected: state.rejectedSample.length
  };
  $('#metricFetched').textContent = String(stats.fetched ?? state.stories.length);
  $('#metricVerified').textContent = String(stats.verified ?? state.stories.length);
  $('#metricRejected').textContent = String(stats.rejected ?? state.rejectedSample.length);

  const list = $('#prismSampleList');
  list.replaceChildren();

  if (state.prismMode === 'signal') {
    const top = [...state.stories]
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, 3);
    if (!top.length) {
      list.append(el('li', 'prism-sample-item', 'No verified stories loaded yet.'));
      return;
    }
    top.forEach((s) => {
      const li = el('li', 'prism-sample-item');
      li.append(
        el('p', 'prism-sample-title', s.title),
        el('div', 'prism-sample-meta', `${s.source} · ${s.category} · Score ${s.score}/100`)
      );
      list.append(li);
    });
  } else {
    const sample = state.rejectedSample.slice(0, 5);
    if (!sample.length) {
      const li = el('li', 'prism-sample-item');
      li.append(el('p', 'prism-sample-title', 'No items filtered out in the current snapshot.'));
      list.append(li);
      return;
    }
    sample.forEach((r) => {
      const li = el('li', 'prism-sample-item');
      li.append(
        el('p', 'prism-sample-title', r.title),
        el('div', 'prism-sample-meta', `${r.source} · Blocked: ${r.reason}`)
      );
      list.append(li);
    });
  }
}

// ── Feed Filtering, Sorting & Rendering ──
function matchesEra(item, era) {
  if (era === 'All') return true;
  const yr = item.year || new Date(item.date).getUTCFullYear();
  if (era === '2021-2026') return yr >= 2021 && yr <= 2026;
  if (era === '2016-2020') return yr >= 2016 && yr <= 2020;
  if (era === '2011-2015') return yr >= 2011 && yr <= 2015;
  if (era === '2006-2010') return yr >= 2006 && yr <= 2010;
  return true;
}

const COUNTRY_ALIASES = {
  usa: 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  us: 'United States',
  uk: 'United Kingdom',
  'u.k.': 'United Kingdom'
};
const NON_COUNTRY_LOCATIONS = new Set(['global', 'europe', 'world', 'international']);

function extractCountry(story) {
  const raw = story?.location?.name;
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s*\([^)]*\)\s*$/g, '').trim();
  const parts = cleaned.split(',');
  const tail = parts[parts.length - 1].trim();
  if (!tail) return null;
  const lower = tail.toLowerCase();
  if (NON_COUNTRY_LOCATIONS.has(lower)) return null;
  return COUNTRY_ALIASES[lower] || tail;
}

function getRankingsDataset() {
  if (state.rankScope === 'live') return state.stories;
  if (state.rankScope === 'all') return allItems();
  return state.archive;
}

function computeCountryRankings() {
  // Use cumulative server-persisted totals for Combined scope so countries & scores added
  // across past 6-hour refreshes are permanently retained even as RSS items rotate!
  if (state.rankScope === 'all' && Array.isArray(state.rankings?.countries) && state.rankings.countries.length > 0) {
    const list = state.rankings.countries.map((r) => ({
      ...r,
      avgScore: typeof r.avgScore === 'number' ? r.avgScore : (r.count ? r.totalScore / r.count : 0)
    }));
    list.sort((a, b) => {
      if (state.rankSort === 'avg') {
        if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
        return b.totalScore - a.totalScore || b.count - a.count;
      }
      if (state.rankSort === 'count') {
        if (b.count !== a.count) return b.count - a.count;
        return b.totalScore - a.totalScore || b.avgScore - a.avgScore;
      }
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
      return b.count - a.count || a.country.localeCompare(b.country);
    });
    return list;
  }

  const rows = new Map();
  const dataset = getRankingsDataset();

  for (const s of dataset) {
    const country = extractCountry(s);
    if (!country) continue;
    const score = Number(s.score) || 0;
    const yr = s.year || (s.date ? new Date(s.date).getUTCFullYear() : null);

    if (!rows.has(country)) {
      rows.set(country, {
        country,
        region: s.region || 'Global',
        totalScore: 0,
        count: 0,
        maxScore: 0,
        topTitle: '',
        minYear: yr || null,
        maxYear: yr || null
      });
    }
    const r = rows.get(country);
    r.totalScore += score;
    r.count += 1;
    if (score >= r.maxScore) {
      r.maxScore = score;
      r.topTitle = s.title || '';
    }
    if (yr && !Number.isNaN(yr)) {
      r.minYear = r.minYear ? Math.min(r.minYear, yr) : yr;
      r.maxYear = r.maxYear ? Math.max(r.maxYear, yr) : yr;
    }
  }

  const list = [...rows.values()].map((r) => ({
    ...r,
    avgScore: r.count ? r.totalScore / r.count : 0
  }));

  list.sort((a, b) => {
    if (state.rankSort === 'avg') {
      if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
      return b.totalScore - a.totalScore || b.count - a.count;
    }
    if (state.rankSort === 'count') {
      if (b.count !== a.count) return b.count - a.count;
      return b.totalScore - a.totalScore || b.avgScore - a.avgScore;
    }
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
    return b.count - a.count || a.country.localeCompare(b.country);
  });

  return list;
}

function focusCountryInFeed(country) {
  const targetMode = state.rankScope === 'live' ? 'live' : state.rankScope === 'archive' ? 'archive' : state.viewMode;
  state.viewMode = targetMode;
  state.category = 'All';
  state.region = 'All';
  state.era = 'All';
  state.search = '';
  state.countryFilter = country;
  $('#regionSelect').value = 'All';
  const eraSel = $('#eraSelect');
  if (eraSel) eraSel.value = 'All';
  const searchInput = $('#searchInput');
  if (searchInput) searchInput.value = '';
  $('#clearSearchBtn')?.classList.remove('visible');
  syncViewSwitchUI();
  renderRegions();
  renderCategoryTabs();
  renderFeed();
  $('#feed')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  showToast(`Showing stories from ${country}`);
}

function renderRankings() {
  const podium = $('#rankingsPodium');
  const tbody = $('#rankingsTableBody');
  const meta = $('#rankingsMeta');
  if (!podium || !tbody) return;

  const list = computeCountryRankings();
  podium.replaceChildren();
  tbody.replaceChildren();

  const scopeLabel =
    state.rankScope === 'live'
      ? 'current live feed'
      : state.rankScope === 'all'
        ? 'combined 20-year archive + live feed'
        : '20-year verified archive (2006–2026)';

  if (meta) {
    if (list.length) {
      meta.textContent = `${list.length} countries ranked from the ${scopeLabel}. #1 leader: ${list[0].country} (${list[0].totalScore} pts). Click any row to filter stories.`;
    } else {
      meta.textContent = `No country-tagged stories found in the ${scopeLabel}.`;
    }
  }

  if (!list.length) {
    const tr = el('tr');
    const td = el('td', 'rankings-empty', 'No ranked countries available yet.');
    td.colSpan = 6;
    tr.append(td);
    tbody.append(tr);
    return;
  }

  // Top 3 Spotlight Cards
  list.slice(0, 3).forEach((row, idx) => {
    const rank = idx + 1;
    const card = el('button', `podium-card rank-${rank}`);
    card.type = 'button';
    card.append(
      el('span', 'podium-rank', rank === 1 ? '#1 LEADER' : `#${rank} PLACE`),
      el('span', 'podium-country', row.country)
    );
    const stats = el('span', 'podium-stats');
    const strong = el('strong', '', `${row.totalScore} pts`);
    stats.append(strong, document.createTextNode(` · ${row.count} ${row.count === 1 ? 'story' : 'stories'} · Avg ${row.avgScore.toFixed(1)}`));
    card.append(stats);
    card.addEventListener('click', () => focusCountryInFeed(row.country));
    podium.append(card);
  });

  const maxMetric =
    state.rankSort === 'avg'
      ? Math.max(...list.map((r) => r.avgScore), 1)
      : state.rankSort === 'count'
        ? Math.max(...list.map((r) => r.count), 1)
        : Math.max(...list.map((r) => r.totalScore), 1);

  list.forEach((row, idx) => {
    const rank = idx + 1;
    const tr = el('tr', rank === 1 ? 'is-leader' : '');
    tr.tabIndex = 0;
    tr.setAttribute('aria-label', `Rank ${rank}: ${row.country}, ${row.totalScore} total points, ${row.count} stories`);

    const tdRank = el('td');
    tdRank.append(el('span', `rank-num${rank <= 3 ? ` r${rank}` : ''}`, `#${rank}`));

    const tdCountry = el('td');
    tdCountry.append(el('span', 'rank-country-name', row.country));
    tdCountry.append(el('span', 'rank-country-sub', row.region));

    const tdScore = el('td', 'rank-score-cell');
    const scoreWrap = el('div', 'rank-score-wrap');
    const barTrack = el('div', 'rank-bar-track');
    const barFill = el('div', 'rank-bar-fill');
    const metricVal = state.rankSort === 'avg' ? row.avgScore : state.rankSort === 'count' ? row.count : row.totalScore;
    barFill.style.width = `${Math.max(8, Math.round((metricVal / maxMetric) * 100))}%`;
    barTrack.append(barFill);
    scoreWrap.append(el('span', 'rank-score-val', String(row.totalScore)), barTrack);
    tdScore.append(scoreWrap);

    const tdCount = el('td', 'rank-mono', String(row.count));
    const tdAvg = el('td', 'rank-mono', row.avgScore.toFixed(1));
    const yearText = row.minYear && row.maxYear
      ? (row.minYear === row.maxYear ? String(row.minYear) : `${row.minYear}–${row.maxYear}`)
      : '—';
    const tdYears = el('td', 'rank-mono', yearText);

    tr.append(tdRank, tdCountry, tdScore, tdCount, tdAvg, tdYears);
    tr.addEventListener('click', () => focusCountryInFeed(row.country));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        focusCountryInFeed(row.country);
      }
    });
    tbody.append(tr);
  });
}

function getFilteredStories() {
  const q = state.search.trim().toLowerCase();
  const base = state.category === '__SAVED__' || (state.countryFilter && state.rankScope === 'all') ? allItems() : activeDataset();
  const out = base.filter((s) => {
    if (state.countryFilter && extractCountry(s) !== state.countryFilter) {
      return false;
    }
    if (state.category === '__NEW__') {
      if (!s.isNew) return false;
    } else if (state.category === '__SAVED__') {
      if (!state.savedIds.has(s.id)) return false;
    } else if (state.category !== 'All' && s.category !== state.category) {
      return false;
    }
    if (state.viewMode === 'archive' && state.category !== '__SAVED__' && !matchesEra(s, state.era)) {
      return false;
    }
    if (state.region !== 'All' && s.region !== state.region) return false;
    if (q) {
      const locName = s.location?.name || '';
      const yrText = s.year ? String(s.year) : '';
      const hay = `${s.title} ${s.summary} ${s.source} ${s.category} ${s.region} ${locName} ${yrText}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (state.sort === 'score') {
    out.sort((a, b) => (b.score || 0) - (a.score || 0) || new Date(b.date) - new Date(a.date));
  } else if (state.sort === 'oldest') {
    out.sort((a, b) => new Date(a.date) - new Date(b.date));
  } else {
    out.sort((a, b) => new Date(b.date) - new Date(a.date));
  }
  return out;
}

function renderCategoryTabs() {
  const dataset = activeDataset();
  const counts = { All: dataset.length };
  let newCount = 0;
  for (const s of dataset) {
    counts[s.category] = (counts[s.category] || 0) + 1;
    if (s.isNew) newCount++;
  }
  let savedCount = 0;
  for (const s of allItems()) {
    if (state.savedIds.has(s.id)) savedCount++;
  }
  const ordered = ['All', ...Object.keys(counts).filter((k) => k !== 'All').sort((a, b) => counts[b] - counts[a])];
  const bar = $('#categoryTabs');
  bar.replaceChildren();

  if (state.countryFilter) {
    const countryBtn = el('button', 'cat-tab active', `${state.countryFilter} ×`);
    countryBtn.type = 'button';
    countryBtn.setAttribute('aria-label', `Clear country filter: ${state.countryFilter}`);
    countryBtn.addEventListener('click', () => {
      state.countryFilter = '';
      renderCategoryTabs();
      renderFeed();
    });
    bar.append(countryBtn);
  }

  if (newCount > 0) {
    const newBtn = el('button', 'cat-tab cat-tab-new' + (state.category === '__NEW__' ? ' active' : ''), `New 6h (${newCount})`);
    newBtn.type = 'button';
    newBtn.setAttribute('role', 'tab');
    newBtn.setAttribute('aria-selected', String(state.category === '__NEW__'));
    newBtn.addEventListener('click', () => {
      state.category = '__NEW__';
      renderCategoryTabs();
      renderFeed();
    });
    bar.append(newBtn);
  }

  if (savedCount > 0) {
    const savedBtn = el('button', 'cat-tab' + (state.category === '__SAVED__' ? ' active' : ''), `Saved (${savedCount})`);
    savedBtn.type = 'button';
    savedBtn.setAttribute('role', 'tab');
    savedBtn.setAttribute('aria-selected', String(state.category === '__SAVED__'));
    savedBtn.addEventListener('click', () => {
      state.category = '__SAVED__';
      renderCategoryTabs();
      renderFeed();
    });
    bar.append(savedBtn);
  }

  ordered.forEach((cat) => {
    const btn = el('button', 'cat-tab' + (state.category === cat ? ' active' : ''), `${cat} (${counts[cat] || 0})`);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(state.category === cat));
    btn.addEventListener('click', () => {
      state.category = cat;
      renderCategoryTabs();
      renderFeed();
    });
    bar.append(btn);
  });
}

function renderFeed() {
  const items = getFilteredStories();
  const grid = $('#storiesGrid');
  grid.replaceChildren();

  const updatedLabel = state.updated ? ` · Updated ${formatDate(state.updated)}` : '';
  const sourcesCount = state.stats?.sourcesActive?.length || new Set(state.stories.map((s) => s.source)).size;
  const dataset = activeDataset();
  const locatedCount = dataset.filter((s) => s.location).length;
  const newCount = state.stories.filter((s) => s.isNew).length;
  const archiveText = state.archive.length ? ` · ${state.archive.length} archive (2006–2026)` : '';
  $('#heroStats').textContent = `${state.stories.length} live stories${archiveText} · ${sourcesCount} feeds${updatedLabel}`;
  const locEl = $('#legendLocated');
  const newEl = $('#legendNew');
  if (locEl) locEl.textContent = `${locatedCount} mapped locations`;
  if (newEl) newEl.textContent = `${newCount} new in 6h update`;
  const viewLabel = state.viewMode === 'archive' ? 'archive milestones (2006–2026)' : 'verified live stories';
  const countryLabel = state.countryFilter ? ` in ${state.countryFilter}` : '';
  $('#feedMeta').textContent = state.countryFilter
    ? `Showing ${items.length} stories${countryLabel}${state.rankScope === 'all' ? ' (2006–2026 + live)' : ''}`
    : `Showing ${items.length} of ${dataset.length} ${viewLabel}${state.viewMode === 'live' ? updatedLabel : ''}`;

  if (!items.length) {
    const empty = el('div', 'feed-empty');
    empty.append(el('p', '', 'No stories match your current filters.'));
    const reset = el('button', 'btn btn-secondary btn-sm', 'Clear filters');
    reset.type = 'button';
    reset.style.marginTop = '12px';
    reset.addEventListener('click', () => {
      state.category = 'All';
      state.region = 'All';
      state.era = 'All';
      state.countryFilter = '';
      state.search = '';
      $('#regionSelect').value = 'All';
      const eraSel = $('#eraSelect');
      if (eraSel) eraSel.value = 'All';
      $('#searchInput').value = '';
      $('#clearSearchBtn').classList.remove('visible');
      renderCategoryTabs();
      renderFeed();
    });
    empty.append(reset);
    grid.append(empty);
    return;
  }

  items.forEach((story) => {
    const card = el('article', 'story-card');
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Open story: ${story.title}`);

    // Real publisher article photo when available (auto-hides cleanly if remote host blocks hotlinking)
    if (story.image && isSafeHttpUrl(story.image)) {
      const media = el('div', 'story-card-media');
      const img = document.createElement('img');
      img.className = 'story-card-img';
      img.src = story.image;
      img.alt = story.title;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => media.remove(), { once: true });
      media.append(img);
      card.append(media);
    }

    const body = el('div', 'story-card-body');
    const top = el('div');
    const meta = el('p', 'story-meta');
    const place = story.location?.name || story.region;
    if (story.isArchive && story.year) {
      meta.append(el('span', 'story-year-label', `${story.year}`), document.createTextNode(' · '));
    }
    meta.append(document.createTextNode(`${story.source} · ${story.category} · ${place} · `));
    meta.append(el('span', 'score-inline', `Score ${story.score}`));
    if (story.isNew) {
      meta.append(el('span', 'new-dot-badge', 'NEW'));
    }
    top.append(meta, el('h3', '', story.title), el('p', 'story-summary', story.summary || 'Open to read the original article.'));

    const foot = el('div', 'story-footer');
    const savedTag = state.savedIds.has(story.id) ? 'Saved · Read story' : 'Read story';
    foot.append(
      el('span', 'story-date', formatDate(story.date)),
      el('span', 'story-open-hint', savedTag)
    );

    body.append(top, foot);
    card.append(body);
    card.addEventListener('click', () => openStory(story.id));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openStory(story.id);
      }
    });
    grid.append(card);
  });
  if (sceneApi && typeof sceneApi.refreshLayout === 'function') {
    sceneApi.refreshLayout();
  }
}

// ── Story Reader Modal + Unique Shareable URL (?story=<id>) ──
function getStoryShareUrl(id) {
  const url = new URL(window.location.href);
  url.searchParams.set('story', id);
  url.hash = '';
  return url.toString();
}

function openStory(id) {
  const story = allItems().find((s) => s.id === id);
  if (!story) return;
  state.currentStoryId = id;

  const placeLabel = story.location?.name || story.region;
  const newLabel = story.isNew ? ' · NEW (6h update)' : '';
  $('#storyDialogMeta').textContent = `${story.source} · ${story.category} · ${placeLabel} · ${formatDate(story.date)}${newLabel}`;
  $('#storyDialogTitle').textContent = story.title;

  const mediaWrap = $('#storyDialogMedia');
  const dialogImg = $('#storyDialogImg');
  const dialogCaption = $('#storyDialogCaption');
  if (story.image && isSafeHttpUrl(story.image)) {
    dialogImg.src = story.image;
    dialogImg.alt = story.title;
    dialogImg.onerror = () => { mediaWrap.hidden = true; };
    dialogCaption.textContent = `Source photo from ${story.source}`;
    mediaWrap.hidden = false;
  } else {
    mediaWrap.hidden = true;
    dialogImg.removeAttribute('src');
  }

  const bookmarkBtn = $('#bookmarkStoryBtn');
  if (bookmarkBtn) {
    const isSaved = state.savedIds.has(story.id);
    bookmarkBtn.textContent = isSaved ? 'Saved' : 'Save';
    bookmarkBtn.setAttribute('aria-pressed', String(isSaved));
    bookmarkBtn.classList.toggle('btn-saved', isSaved);
  }

  $('#storyDialogSummary').textContent = story.summary || 'Read the full report directly from the publisher.';
  $('#storyDialogScore').textContent = `Constructive signal score: ${story.score}/100 (verified feed source, tracking parameters stripped).`;

  const ext = $('#storyExternalLink');
  const safeUrl = isSafeHttpUrl(story.url) ? story.url : '#';
  ext.href = safeUrl;

  const dialog = $('#storyDialog');
  if (!dialog.open) dialog.showModal();

  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('story', id);
  history.replaceState(null, '', nextUrl.toString());
}

function closeStoryUrlParam() {
  state.currentStoryId = null;
  const nextUrl = new URL(window.location.href);
  if (nextUrl.searchParams.has('story')) {
    nextUrl.searchParams.delete('story');
    history.replaceState(null, '', nextUrl.toString());
  }
}

// ── Submit Story Modal & Anti-Clickbait Pre-Check ──
function evaluateSubmission() {
  const title = $('#subTitle').value.trim();
  const rawUrl = $('#subUrl').value.trim();
  const note = $('#subNote').value.trim();
  const combined = `${title} ${note}`;

  const cleanedUrl = rawUrl ? stripTracking(rawUrl) : null;
  const checks = [
    {
      label: title.length >= 16 ? 'Headline length looks informative' : 'Headline should be at least 16 characters',
      status: !title ? 'idle' : (title.length >= 16 ? 'pass' : 'warn')
    },
    {
      label: !title || !isAllCaps(title) ? 'Not shouting in all-caps' : 'Avoid all-caps headlines',
      status: !title ? 'idle' : (!isAllCaps(title) ? 'pass' : 'warn')
    },
    {
      label: !combined || !BLOCK_CLICKBAIT.test(combined) ? 'No clickbait phrasing detected' : 'Clickbait phrasing detected',
      status: !title ? 'idle' : (!BLOCK_CLICKBAIT.test(combined) ? 'pass' : 'warn')
    },
    {
      label: !combined || !BLOCK_NEGATIVE.test(combined) ? 'No crisis or negative keywords detected' : 'Negative or crisis keyword detected',
      status: !title ? 'idle' : (!BLOCK_NEGATIVE.test(combined) ? 'pass' : 'warn')
    },
    {
      label: cleanedUrl
        ? (cleanedUrl !== rawUrl ? 'Valid URL (tracking params will be stripped)' : 'Valid HTTPS/HTTP link')
        : 'Enter a valid https:// source URL',
      status: !rawUrl ? 'idle' : (cleanedUrl ? 'pass' : 'warn')
    }
  ];

  const list = $('#precheckList');
  list.replaceChildren();
  checks.forEach((c) => {
    const prefix = c.status === 'pass' ? '[OK] ' : (c.status === 'warn' ? '[!] ' : '[ ] ');
    list.append(el('li', c.status, prefix + c.label));
  });

  const allPass = checks.every((c) => c.status === 'pass');
  return { allPass, title, cleanedUrl, note };
}

function buildSubmissionJson() {
  const title = $('#subTitle').value.trim();
  const url = stripTracking($('#subUrl').value.trim()) || $('#subUrl').value.trim();
  const region = $('#subRegion').value;
  const note = $('#subNote').value.trim();
  return JSON.stringify({
    title,
    url,
    source: 'Community Submission',
    summary: note,
    region,
    date: new Date().toISOString()
  }, null, 2);
}

// ── Load & Refresh Real Feed Data ──
async function loadStories(bustCache = false) {
  const suffix = bustCache ? `?t=${Date.now()}` : '';
  const [liveRes, archRes, rankRes] = await Promise.allSettled([
    fetch(`./data/stories.json${suffix}`, { cache: 'no-store' }),
    fetch(`./data/archive.json${suffix}`, { cache: 'no-store' }),
    fetch(`./data/rankings.json${suffix}`, { cache: 'no-store' })
  ]);

  if (liveRes.status === 'fulfilled' && liveRes.value.ok) {
    const data = await liveRes.value.json();
    state.stories = Array.isArray(data.stories) ? data.stories : [];
    state.rejectedSample = Array.isArray(data.rejectedSample) ? data.rejectedSample : [];
    state.stats = data.stats || null;
    state.updated = data.updated || null;
  } else {
    state.stories = [];
    state.rejectedSample = [];
    state.stats = null;
    showToast('Could not load data/stories.json');
  }

  if (archRes.status === 'fulfilled' && archRes.value.ok) {
    const adata = await archRes.value.json();
    state.archive = Array.isArray(adata.stories) ? adata.stories : [];
  } else {
    state.archive = [];
  }

  if (rankRes.status === 'fulfilled' && rankRes.value.ok) {
    state.rankings = await rankRes.value.json();
  } else {
    state.rankings = null;
  }

  // Deep-link support: ?story=<id> (switches to archive view automatically for a-* IDs)
  const params = new URLSearchParams(window.location.search);
  const deepId = params.get('story');
  if (deepId && state.archive.some((s) => s.id === deepId)) {
    state.viewMode = 'archive';
    syncViewSwitchUI();
  }

  if (sceneApi && typeof sceneApi.setStoryMarkers === 'function') {
    sceneApi.setStoryMarkers(activeDataset());
  }
  renderRegions();
  renderPrismPanel();
  renderCategoryTabs();
  renderFeed();
  renderRankings();

  if (deepId && allItems().some((s) => s.id === deepId)) {
    openStory(deepId);
  }
}

function syncViewSwitchUI() {
  const liveBtn = $('#viewLiveBtn');
  const archBtn = $('#viewArchiveBtn');
  const eraSel = $('#eraSelect');
  const isArch = state.viewMode === 'archive';
  liveBtn?.classList.toggle('active', !isArch);
  archBtn?.classList.toggle('active', isArch);
  liveBtn?.setAttribute('aria-pressed', String(!isArch));
  archBtn?.setAttribute('aria-pressed', String(isArch));
  if (eraSel) eraSel.hidden = !isArch;
}

async function handleRefresh() {
  const btn = $('#refreshFeedBtn');
  btn.disabled = true;
  btn.textContent = 'Refreshing…';
  try {
    // Attempt server-side live RSS refresh when running on Express
    const apiRes = await fetch('./api/refresh', { method: 'POST' });
    if (apiRes.ok) {
      await loadStories(true);
      showToast(`Feed refreshed (${state.stories.length} stories)`);
    } else {
      await loadStories(true);
      showToast('Reloaded latest feed snapshot');
    }
  } catch {
    // Static hosts (e.g. GitHub Pages) reload data/stories.json directly
    await loadStories(true);
    showToast('Reloaded latest feed snapshot');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Refresh';
  }
}

// ── Wire All Interactive Controls ──
function bindControls() {
  // Smooth scroll chapter dots
  $$('.chapter-dot').forEach((dot) => {
    dot.addEventListener('click', () => {
      const target = document.getElementById(dot.dataset.scroll);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  // Back to top button
  $('#backToTopBtn').addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // Guarded repo link
  $('#repoLink').addEventListener('click', (e) => {
    e.preventDefault();
    openExternalSafe(REPO_URL);
  });

  // Filter feed to active region from Chapter 2
  $('#viewRegionFeedBtn').addEventListener('click', () => {
    const regName = REGIONS[state.activeRegionIdx].name;
    state.countryFilter = '';
    state.region = regName;
    $('#regionSelect').value = regName;
    renderFeed();
    $('#feed').scrollIntoView({ behavior: 'smooth', block: 'start' });
    showToast(`Filtered to ${regName}`);
  });

  // Country Rankings scope & sort controls
  const setRankScope = (scope) => {
    state.rankScope = scope;
    const btns = [
      ['#rankScopeArchiveBtn', 'archive'],
      ['#rankScopeAllBtn', 'all'],
      ['#rankScopeLiveBtn', 'live']
    ];
    for (const [sel, val] of btns) {
      const b = $(sel);
      if (!b) continue;
      const active = scope === val;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    }
    renderRankings();
  };
  $('#rankScopeArchiveBtn')?.addEventListener('click', () => setRankScope('archive'));
  $('#rankScopeAllBtn')?.addEventListener('click', () => setRankScope('all'));
  $('#rankScopeLiveBtn')?.addEventListener('click', () => setRankScope('live'));
  $('#rankSortSelect')?.addEventListener('change', (e) => {
    state.rankSort = e.target.value;
    renderRankings();
  });

  // Prism mode toggle
  const setPrism = (mode) => {
    state.prismMode = mode;
    if (sceneApi) sceneApi.setPrismMode(mode);
    const sigBtn = $('#prismSignalBtn');
    const noiseBtn = $('#prismNoiseBtn');
    sigBtn.classList.toggle('active', mode === 'signal');
    noiseBtn.classList.toggle('active', mode === 'noise');
    sigBtn.setAttribute('aria-pressed', String(mode === 'signal'));
    noiseBtn.setAttribute('aria-pressed', String(mode === 'noise'));
    renderPrismPanel();
  };
  $('#prismSignalBtn').addEventListener('click', () => setPrism('signal'));
  $('#prismNoiseBtn').addEventListener('click', () => setPrism('noise'));

  // Live Feed vs 20-Year Archive switcher
  const setViewMode = (mode) => {
    state.viewMode = mode === 'archive' ? 'archive' : 'live';
    state.category = 'All';
    state.era = 'All';
    state.countryFilter = '';
    const eraSel = $('#eraSelect');
    if (eraSel) eraSel.value = 'All';
    syncViewSwitchUI();
    if (sceneApi && typeof sceneApi.setStoryMarkers === 'function') {
      sceneApi.setStoryMarkers(activeDataset());
    }
    renderRegions();
    renderCategoryTabs();
    renderFeed();
    showToast(state.viewMode === 'archive' ? `20-year archive (${state.archive.length} milestones)` : `Live feed (${state.stories.length} stories)`);
  };
  $('#viewLiveBtn')?.addEventListener('click', () => setViewMode('live'));
  $('#viewArchiveBtn')?.addEventListener('click', () => setViewMode('archive'));
  $('#capOpenArchiveBtn')?.addEventListener('click', () => {
    setViewMode('archive');
    $('#feed')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#capOpenSubmitBtn')?.addEventListener('click', () => {
    evaluateSubmission();
    const dlg = $('#submitDialog');
    if (dlg && !dlg.open) dlg.showModal();
  });
  $('#eraSelect')?.addEventListener('change', (e) => {
    state.countryFilter = '';
    state.era = e.target.value;
    renderFeed();
  });

  // Search, Region, Sort, Refresh
  const searchInput = $('#searchInput');
  const clearSearchBtn = $('#clearSearchBtn');
  searchInput.addEventListener('input', () => {
    state.countryFilter = '';
    state.search = searchInput.value;
    clearSearchBtn.classList.toggle('visible', state.search.length > 0);
    renderFeed();
  });
  clearSearchBtn.addEventListener('click', () => {
    state.countryFilter = '';
    state.search = '';
    searchInput.value = '';
    clearSearchBtn.classList.remove('visible');
    renderFeed();
    searchInput.focus();
  });
  $('#regionSelect').addEventListener('change', (e) => {
    state.countryFilter = '';
    state.region = e.target.value;
    renderFeed();
  });
  $('#sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderFeed();
  });
  $('#refreshFeedBtn').addEventListener('click', handleRefresh);

  // Story Reader modal controls
  const storyDialog = $('#storyDialog');
  $('#closeStoryBtn').addEventListener('click', () => storyDialog.close());
  storyDialog.addEventListener('close', closeStoryUrlParam);
  storyDialog.addEventListener('click', (e) => {
    if (e.target === storyDialog) storyDialog.close();
  });
  $('#copyStoryLinkBtn').addEventListener('click', () => {
    if (!state.currentStoryId) return;
    copyText(getStoryShareUrl(state.currentStoryId), 'Share link copied');
  });
  $('#shareXBtn')?.addEventListener('click', () => {
    const s = allItems().find((x) => x.id === state.currentStoryId);
    if (!s) return;
    const url = getStoryShareUrl(s.id);
    const text = `${s.title} — via SUNLINE`;
    openExternalSafe(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`);
  });
  $('#shareFarcasterBtn')?.addEventListener('click', () => {
    const s = allItems().find((x) => x.id === state.currentStoryId);
    if (!s) return;
    const url = getStoryShareUrl(s.id);
    const text = `${s.title} (${s.source})`;
    openExternalSafe(`https://warpcast.com/~/compose?text=${encodeURIComponent(text)}&embeds[]=${encodeURIComponent(url)}`);
  });
  $('#bookmarkStoryBtn')?.addEventListener('click', (e) => {
    if (!state.currentStoryId) return;
    const id = state.currentStoryId;
    const nowSaved = !state.savedIds.has(id);
    if (nowSaved) state.savedIds.add(id);
    else state.savedIds.delete(id);
    persistSavedIds(state.savedIds);
    e.currentTarget.textContent = nowSaved ? 'Saved' : 'Save';
    e.currentTarget.setAttribute('aria-pressed', String(nowSaved));
    e.currentTarget.classList.toggle('btn-saved', nowSaved);
    renderCategoryTabs();
    renderFeed();
    showToast(nowSaved ? 'Saved for your morning feed' : 'Removed from saved');
  });
  $('#storyExternalLink').addEventListener('click', (e) => {
    const href = e.currentTarget.getAttribute('href');
    if (!href || href === '#') {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    openExternalSafe(href);
  });

  // Submit story modal controls
  const submitDialog = $('#submitDialog');
  $('#openSubmitBtn').addEventListener('click', () => {
    evaluateSubmission();
    if (!submitDialog.open) submitDialog.showModal();
  });
  $('#closeSubmitBtn').addEventListener('click', () => submitDialog.close());
  submitDialog.addEventListener('click', (e) => {
    if (e.target === submitDialog) submitDialog.close();
  });
  ['#subTitle', '#subUrl', '#subNote'].forEach((sel) => {
    $(sel).addEventListener('input', evaluateSubmission);
  });
  $('#copyJsonBtn').addEventListener('click', () => {
    const { allPass } = evaluateSubmission();
    if (!allPass) {
      showToast('Please clear pre-check warnings first');
      return;
    }
    copyText(buildSubmissionJson(), 'Story JSON copied to clipboard');
  });
  $('#submitForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const { allPass, title, cleanedUrl, note } = evaluateSubmission();
    if (!allPass) {
      showToast('Fix the flagged pre-check items before submitting');
      return;
    }
    const region = $('#subRegion').value;
    const body = `Link: ${cleanedUrl}\nRegion: ${region}\n\n${note || ''}\n\nSubmitted via SUNLINE anti-clickbait pre-check.`;
    const issueUrl = `${REPO_URL}/issues/new?title=${encodeURIComponent('Spark: ' + title)}&body=${encodeURIComponent(body)}`;
    openExternalSafe(issueUrl);
    submitDialog.close();
    e.target.reset();
    evaluateSubmission();
  });

  // Collapsible 3D Control Dock (start collapsed on mobile so it never overlaps headings)
  const dockWrap = $('#dockWrap');
  const dockToggle = $('#dockToggleBtn');
  if (window.innerWidth <= 860) {
    dockWrap.classList.add('collapsed');
    dockToggle.setAttribute('aria-expanded', 'false');
    dockToggle.textContent = 'Controls';
  }
  const toggleDock = () => {
    const collapsed = dockWrap.classList.toggle('collapsed');
    dockToggle.setAttribute('aria-expanded', String(!collapsed));
    dockToggle.textContent = collapsed ? 'Controls' : 'Hide controls';
  };
  dockToggle.addEventListener('click', toggleDock);

  // Keyboard shortcut 'H' to toggle dock (ignored inside inputs)
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 'h' && !e.target.closest('input, textarea, select') && !storyDialog.open && !submitDialog.open) {
      toggleDock();
    }
  });

  // 3D Scene Dock Buttons
  $('#orbitToggleBtn').addEventListener('click', (e) => {
    if (!sceneApi) return;
    const paused = sceneApi.toggleOrbit();
    e.currentTarget.textContent = paused ? 'Play orbit' : 'Pause orbit';
    e.currentTarget.setAttribute('aria-pressed', String(paused));
  });

  $('#nextRegionBtn').addEventListener('click', () => {
    if (!sceneApi) {
      state.activeRegionIdx = (state.activeRegionIdx + 1) % REGIONS.length;
      renderRegions();
      return;
    }
    sceneApi.nextRegion();
    showToast(`Orbiting to ${REGIONS[state.activeRegionIdx].label}`);
  });

  $('#resetCameraBtn').addEventListener('click', () => {
    if (!sceneApi) return;
    sceneApi.resetCamera();
    showToast('Camera reset');
  });

  $('#globeZoomInBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!sceneApi || typeof sceneApi.zoomBy !== 'function') return;
    sceneApi.zoomBy(0.35);
  });

  $('#globeZoomOutBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!sceneApi || typeof sceneApi.zoomBy !== 'function') return;
    sceneApi.zoomBy(-0.35);
  });

  $('#motionToggleBtn').addEventListener('click', (e) => {
    if (!sceneApi) return;
    const enabled = sceneApi.toggleMotion();
    e.currentTarget.textContent = enabled ? 'Motion on' : 'Motion off';
    e.currentTarget.setAttribute('aria-pressed', String(enabled));
  });
}

// ── Boot ──
const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
if (prefersReduced) {
  const mBtn = $('#motionToggleBtn');
  mBtn.textContent = 'Motion off';
  mBtn.setAttribute('aria-pressed', 'false');
}

const scrollBar = $('#scrollBar');
const canvas = $('#bgCanvas');

sceneApi = initSunlineScene(canvas, {
  reducedMotion: prefersReduced,
  onRegionChange: (idx) => {
    state.activeRegionIdx = idx;
    renderRegions();
  },
  onRegionClick: (idx, region) => {
    state.activeRegionIdx = idx;
    state.region = region.name;
    state.category = 'All';
    $('#regionSelect').value = region.name;
    renderRegions();
    renderCategoryTabs();
    renderFeed();
    const count = countForRegion(region.name);
    showToast(`${region.label} — ${count} ${count === 1 ? 'story' : 'stories'}`);
    $('#feed').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  onStoryPinClick: (marker) => {
    if (marker.stories.length === 1) {
      const s = marker.stories[0];
      showToast(`${marker.name}${s.isNew ? ' · NEW in 6h update' : ''}`);
      openStory(s.id);
      return;
    }
    state.category = 'All';
    state.region = 'All';
    state.search = marker.name;
    $('#regionSelect').value = 'All';
    $('#searchInput').value = marker.name;
    $('#clearSearchBtn').classList.add('visible');
    renderCategoryTabs();
    renderFeed();
    showToast(`${marker.name} — ${marker.stories.length} stories${marker.hasNew ? ' (incl. NEW)' : ''}`);
    $('#feed').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  onScrollProgress: (p) => {
    scrollBar.style.transform = `scaleX(${Math.min(1, Math.max(0, p))})`;
  },
  onZoomChange: (z) => {
    const el = $('#globeZoomLevel');
    if (el) el.textContent = `${z.toFixed(1)}×`;
  },
  onFallback: () => {
    document.body.classList.add('webgl-fallback');
  }
});

if (!sceneApi) {
  document.body.classList.add('webgl-fallback');
}

bindControls();
setupScrollSpy();
evaluateSubmission();
loadStories(false);
