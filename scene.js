import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { createPoliticalGlobe, latLonToVec3 } from './political-globe.js';
import { createSignalPrism } from './prism.js';

gsap.registerPlugin(ScrollTrigger);

export const REGIONS = [
  { name: 'Americas', lat: 24, lon: -88, label: 'Americas', summary: 'Clean energy, community rescues & North/South American research' },
  { name: 'Europe', lat: 48, lon: 14, label: 'Europe', summary: 'Offshore wind, civic design & urban restoration milestones' },
  { name: 'Africa', lat: 4, lon: 20, label: 'Africa', summary: 'Marine biodiversity, solar expansion & local innovation' },
  { name: 'Asia-Pacific', lat: 20, lon: 102, label: 'Asia-Pacific', summary: 'River recovery, recycling enterprises & Pacific conservation' }
];

function detectSoftwareGl() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createBokehTexture() {
  const c = document.createElement('canvas');
  c.width = 48;
  c.height = 48;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(24, 24, 1, 24, 24, 23);
  g.addColorStop(0, 'rgba(255, 255, 255, 1)');
  g.addColorStop(0.32, 'rgba(255, 240, 210, 0.65)');
  g.addColorStop(0.7, 'rgba(125, 211, 252, 0.16)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 48, 48);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Exact globe rotation angles bringing a geographic lat/lon toward the +Z camera.
 */
function targetAnglesForRegion(lat, lon) {
  return {
    rotX: THREE.MathUtils.degToRad(lat) * 0.45,
    rotY: -THREE.MathUtils.degToRad(lon + 90)
  };
}

export function initSunlineScene(canvas, options = {}) {
  const {
    reducedMotion = false,
    onRegionChange = () => {},
    onRegionClick = () => {},
    onStoryPinClick = () => {},
    onScrollProgress = () => {},
    onZoomChange = () => {},
    onFallback = () => {}
  } = options;

  const isSoftwareGl = detectSoftwareGl();
  const isMobile = window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 860;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isSoftwareGl && !isMobile,
      alpha: true,
      powerPreference: 'high-performance'
    });
  } catch {
    onFallback();
    return null;
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.14;
  const maxDpr = isSoftwareGl ? 1 : (isMobile ? 1.25 : 1.75);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
  // Transparent clear so the real cinematic Milky Way WebP (.galaxy-bg) renders natively underneath with zero shader cost
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const galaxyBgEl = document.querySelector('.galaxy-bg');

  // Defer studio PMREM environment generation until after first frame on desktop
  // so the hero globe paints immediately without startup shader stall.
  let deferredEnvTimer = 0;
  let envTexture = null;
  if (!isMobile && !isSoftwareGl) {
    const buildEnv = () => {
      if (state.disposed || state.contextLost) return;
      try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        scene.environment = envTexture;
        pmrem.dispose();
      } catch {
        // 3-point lighting rig remains active as fallback
      }
    };
    deferredEnvTimer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(buildEnv, { timeout: 600 });
      } else {
        buildEnv();
      }
    }, 220);
  }

  const camera = new THREE.PerspectiveCamera(42, window.innerWidth / Math.max(window.innerHeight, 1), 0.1, 120);
  camera.position.set(0, 0, isMobile ? 7.6 : 7.3);

  // Warm/cool 3-point orbital lighting for living specular ocean sheen and sculpted depth
  const hemiLight = new THREE.HemisphereLight(0xdcebff, 0x0d2140, 1.45);
  scene.add(hemiLight);
  const keyLight = new THREE.DirectionalLight(0xffedd0, 2.35);
  keyLight.position.set(7.5, 4.2, 8.5);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x4cb8ff, 1.25);
  rimLight.position.set(-8, 2.5, -5);
  scene.add(rimLight);

  // Ultra-light soft-bokeh foreground parallax layer floating over the real Milky Way image
  // (No blocky shader cells or heavy FBM noise — crisp 60fps scrolling & zooming on mobile!)
  const bokehTex = createBokehTexture();
  const starLayers = [];

  function buildPointLayer(count, minR, maxR, size, opacity, colorList) {
    const pos = new Float32Array(count * 3);
    const cols = new Float32Array(count * 3);
    const tmp = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const r = minR + Math.random() * (maxR - minR);
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      pos[i * 3 + 1] = r * Math.sin(ph) * Math.sin(th);
      pos[i * 3 + 2] = r * Math.cos(ph);
      tmp.setHex(colorList[i % colorList.length]);
      cols[i * 3] = tmp.r;
      cols[i * 3 + 1] = tmp.g;
      cols[i * 3 + 2] = tmp.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    const mat = new THREE.PointsMaterial({
      size,
      map: bokehTex,
      vertexColors: true,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const pts = new THREE.Points(geo, mat);
    scene.add(pts);
    return pts;
  }

  starLayers.push(buildPointLayer(isMobile ? 64 : 130, 10, 26, isMobile ? 0.16 : 0.14, 0.34, [0xffffff, 0xc7e8ff, 0xffe4b8]));

  // TRUE full-360° floating colorful political 3D Earth globe
  const EARTH_RADIUS = 2.15;
  const earth = createPoliticalGlobe(EARTH_RADIUS, {
    isMobile,
    maxAnisotropy: renderer.capabilities.getMaxAnisotropy()
  });
  scene.add(earth.group);

  // Interactive clickable 3D beacon pins + floating HTML continent labels
  const pinLayer = document.getElementById('globePinLayer');
  const raycaster = new THREE.Raycaster();
  const pointerNDC = new THREE.Vector2();
  const hitTargets = [];
  const _up = new THREE.Vector3(0, 1, 0);
  const _worldPos = new THREE.Vector3();
  const _worldNorm = new THREE.Vector3();
  const _toCam = new THREE.Vector3();
  const _proj = new THREE.Vector3();

  const beacons = REGIONS.map((region, idx) => {
    const holder = new THREE.Group();
    const pos = latLonToVec3(region.lat, region.lon, EARTH_RADIUS * 1.008);
    holder.position.copy(pos);
    const localNorm = pos.clone().normalize();
    holder.quaternion.setFromUnitVectors(_up, localNorm);

    const spireMat = new THREE.MeshBasicMaterial({
      color: idx === 3 ? 0xf5b841 : 0x38bdf8,
      transparent: true,
      opacity: 0.94
    });
    const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.026, 0.30, 8), spireMat);
    spire.position.y = 0.15;
    holder.add(spire);

    const tipMat = new THREE.MeshBasicMaterial({
      color: idx === 3 ? 0xfde68a : 0x7dd3fc,
      transparent: true,
      opacity: 1
    });
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.056, 10, 10), tipMat);
    tip.position.y = 0.31;
    holder.add(tip);

    const ringMat = new THREE.MeshBasicMaterial({
      color: idx === 3 ? 0xf5b841 : 0x38bdf8,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.13, 20), ringMat);
    ring.rotation.x = Math.PI * 0.5;
    ring.position.y = 0.02;
    holder.add(ring);

    const hitSphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 8, 8),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitSphere.position.y = 0.16;
    hitSphere.userData = { regionIndex: idx };
    holder.add(hitSphere);
    hitTargets.push(hitSphere);

    earth.group.add(holder);

    let labelBtn = null;
    if (pinLayer) {
      labelBtn = document.createElement('button');
      labelBtn.type = 'button';
      labelBtn.className = 'globe-pin-label' + (idx === 3 ? ' active' : '');
      labelBtn.textContent = region.label;
      labelBtn.setAttribute('aria-label', `View stories from ${region.label}`);
      labelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.activeRegion = idx;
        state.focusMode = true;
        onRegionChange(idx, region);
        onRegionClick(idx, region);
      });
      pinLayer.appendChild(labelBtn);
    }

    return { region, holder, localNorm, spireMat, tipMat, ring, ringMat, tip, labelBtn };
  });

  // Blinking city/country circles for real verified good-news stories
  const storyDotsGroup = new THREE.Group();
  earth.group.add(storyDotsGroup);
  const storyArcsGroup = new THREE.Group();
  earth.group.add(storyArcsGroup);
  const storyHitTargets = [];
  let storyMarkers = [];
  let storyArcs = [];

  // Shared lightweight geometries & radial territory glow texture (reused across all dots & relief pads)
  function createTerritoryGlowTexture() {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
    g.addColorStop(0.45, 'rgba(255, 255, 255, 0.34)');
    g.addColorStop(0.8, 'rgba(255, 255, 255, 0.08)');
    g.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function shortPlaceLabel(fullName = '') {
    return String(fullName)
      .replace(/\s*\([^)]*\)\s*$/g, '')
      .split(',')[0]
      .trim();
  }

  const territoryGlowTex = createTerritoryGlowTexture();

  // Subtle 3D raised relief plateaus so active cities/states stand slightly proud of continents
  const padGeo = new THREE.CylinderGeometry(0.086, 0.106, 0.018, 22);
  const padRimGeo = new THREE.RingGeometry(0.078, 0.090, 22);
  const padApronGeo = new THREE.CircleGeometry(0.165, 22);
  const newPadGeo = new THREE.CylinderGeometry(0.118, 0.146, 0.036, 24);
  const newPadRimGeo = new THREE.RingGeometry(0.108, 0.122, 24);
  const newPadApronGeo = new THREE.CircleGeometry(0.245, 24);

  const dotBackGeo = new THREE.CircleGeometry(0.050, 16);
  const dotCoreGeo = new THREE.CircleGeometry(0.030, 16);
  const dotRingGeo = new THREE.RingGeometry(0.036, 0.064, 20);
  const newBackGeo = new THREE.CircleGeometry(0.064, 16);
  const newCoreGeo = new THREE.CircleGeometry(0.040, 16);
  const newRingGeo = new THREE.RingGeometry(0.048, 0.086, 22);
  const newRing2Geo = new THREE.RingGeometry(0.055, 0.094, 22);
  const dotHitGeo = new THREE.SphereGeometry(isMobile ? 0.20 : 0.15, 8, 8);
  const newSpireGeo = new THREE.CylinderGeometry(0.01, 0.018, 0.18, 6);
  const arcCometGeo = new THREE.SphereGeometry(isMobile ? 0.036 : 0.03, 10, 10);
  const arcHaloGeo = new THREE.SphereGeometry(isMobile ? 0.072 : 0.06, 10, 10);

  function clearStoryArcs() {
    for (const a of storyArcs) {
      a.tubeGeo.dispose();
      a.tubeMat.dispose();
      a.coreGeo.dispose();
      a.coreMat.dispose();
      a.cometMat.dispose();
      a.haloMat.dispose();
      storyArcsGroup.remove(a.holder);
    }
    storyArcs = [];
  }

  function buildStoryArcs(markers = []) {
    clearStoryArcs();
    if (markers.length < 2) return;

    // Pick a globally balanced route across distinct regions first, then well-spaced cities
    const selected = [];
    const seenRegions = new Set();
    const sorted = [...markers].sort((a, b) => {
      if (a.hasNew !== b.hasNew) return a.hasNew ? -1 : 1;
      return b.stories.length - a.stories.length;
    });

    for (const m of sorted) {
      if (seenRegions.has(m.region)) continue;
      selected.push(m);
      seenRegions.add(m.region);
    }
    for (const m of sorted) {
      if (selected.length >= (isMobile ? 5 : 7)) break;
      if (selected.includes(m)) continue;
      const p = latLonToVec3(m.lat, m.lon, 1);
      const farEnough = selected.every((s) => p.distanceTo(latLonToVec3(s.lat, s.lon, 1)) > 0.36);
      if (farEnough) selected.push(m);
    }

    // Order selected nodes as a graceful sweeping ring around Earth by longitude
    selected.sort((a, b) => a.lon - b.lon);
    if (selected.length < 2) return;

    const arcPairs = [];
    for (let i = 0; i < selected.length - 1; i++) {
      arcPairs.push([selected[i], selected[i + 1]]);
    }
    // Close the global sunrise loop if we have 3+ nodes
    if (selected.length >= 3) {
      arcPairs.push([selected[selected.length - 1], selected[0]]);
    }

    const rSurface = EARTH_RADIUS * 1.022;
    const tubularSegs = isMobile ? 36 : 52;

    arcPairs.forEach(([from, to], idx) => {
      const start = latLonToVec3(from.lat, from.lon, rSurface);
      const end = latLonToVec3(to.lat, to.lon, rSurface);
      const dist = start.distanceTo(end);
      if (dist < 0.25) return;

      // Elevated midpoint along the great-circle bisector for soaring orbital arcs
      const mid = start.clone().add(end).multiplyScalar(0.5);
      if (mid.lengthSq() < 0.001) {
        mid.set(0, 1, 0);
      }
      const apex = mid.normalize().multiplyScalar(
        EARTH_RADIUS * (1.14 + Math.min(0.42, (dist / (EARTH_RADIUS * 2)) * 0.42))
      );
      const curve = new THREE.QuadraticBezierCurve3(start, apex, end);
      const isHighlight = Boolean(from.hasNew || to.hasNew);

      const holder = new THREE.Group();

      // Soft outer luminous energy ribbon
      const tubeGeo = new THREE.TubeGeometry(curve, tubularSegs, isHighlight ? 0.014 : 0.01, 6, false);
      const tubeMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uPhase: { value: idx * 0.27 },
          uSpeed: { value: isHighlight ? 0.34 : 0.22 },
          uOpacity: { value: 1.0 },
          uColorA: { value: new THREE.Color(isHighlight ? 0xf5b841 : 0x38bdf8) },
          uColorB: { value: new THREE.Color(isHighlight ? 0x38bdf8 : 0x7dd3fc) }
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uPhase;
          uniform float uSpeed;
          uniform float uOpacity;
          uniform vec3 uColorA;
          uniform vec3 uColorB;
          varying vec2 vUv;
          void main() {
            float edgeFade = smoothstep(0.0, 0.14, vUv.x) * (1.0 - smoothstep(0.86, 1.0, vUv.x));
            float travel = fract(uTime * uSpeed + uPhase);
            float d = abs(vUv.x - travel);
            float pulse = smoothstep(0.20, 0.0, d);
            float tail = smoothstep(0.32, 0.0, mod(travel - vUv.x + 1.0, 1.0)) * 0.65;
            vec3 col = mix(uColorA, uColorB, vUv.x);
            col += vec3(1.0, 0.96, 0.80) * pulse * 0.65;
            float alpha = (0.18 + tail + pulse * 0.85) * edgeFade * uOpacity;
            gl_FragColor = vec4(col, alpha);
          }
        `
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      holder.add(tubeMesh);

      // Crisp inner filament core for jewel-like clarity against space
      const coreGeo = new THREE.TubeGeometry(curve, tubularSegs, isHighlight ? 0.005 : 0.0038, 4, false);
      const coreMat = new THREE.MeshBasicMaterial({
        color: isHighlight ? 0xfde68a : 0xbae6fd,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      holder.add(coreMesh);

      // Traveling luminous comet head + soft additive halo
      const cometMat = new THREE.MeshBasicMaterial({
        color: isHighlight ? 0xfff3b0 : 0x7dd3fc,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const comet = new THREE.Mesh(arcCometGeo, cometMat);

      const haloMat = new THREE.MeshBasicMaterial({
        color: isHighlight ? 0xf5b841 : 0x38bdf8,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const halo = new THREE.Mesh(arcHaloGeo, haloMat);
      comet.add(halo);
      holder.add(comet);

      storyArcsGroup.add(holder);
      storyArcs.push({
        holder,
        curve,
        tubeGeo,
        tubeMat,
        coreGeo,
        coreMat,
        comet,
        cometMat,
        haloMat,
        phase: idx * 0.27,
        speed: isHighlight ? 0.34 : 0.22
      });
    });
  }

  function clearStoryMarkers() {
    clearStoryArcs();
    for (const m of storyMarkers) {
      m.apronMat.dispose();
      m.padMat.dispose();
      m.padRimMat.dispose();
      m.backMat.dispose();
      m.coreMat.dispose();
      m.ringMat.dispose();
      m.ring2Mat?.dispose();
      m.spireMat?.dispose();
      m.labelBtn?.remove();
      storyDotsGroup.remove(m.holder);
    }
    storyMarkers = [];
    storyHitTargets.length = 0;
  }

  function buildStoryMarkers(stories = []) {
    clearStoryMarkers();
    // Group stories sharing the same real-world city/state/country name
    const groups = new Map();
    for (const s of stories) {
      if (!s.location || typeof s.location.lat !== 'number' || typeof s.location.lon !== 'number') continue;
      const key = s.location.name;
      if (!groups.has(key)) {
        groups.set(key, {
          name: s.location.name,
          shortName: shortPlaceLabel(s.location.name),
          lat: s.location.lat,
          lon: s.location.lon,
          region: s.region,
          hasNew: false,
          stories: []
        });
      }
      const g = groups.get(key);
      g.stories.push(s);
      if (s.isNew) g.hasNew = true;
    }

    let idx = 0;
    for (const entry of groups.values()) {
      const holder = new THREE.Group();
      // Sit right against the curved continent surface so the raised relief pad looks organically embossed
      const pos = latLonToVec3(entry.lat, entry.lon, EARTH_RADIUS * 1.008);
      holder.position.copy(pos);
      const localNorm = pos.clone().normalize();
      holder.quaternion.setFromUnitVectors(_up, localNorm);

      const padHeight = entry.hasNew ? 0.036 : 0.018;
      const topY = padHeight + 0.002;

      // Soft territory area glow spotlight resting slightly above the country/continent texture
      const apronMat = new THREE.MeshBasicMaterial({
        map: territoryGlowTex,
        color: entry.hasNew ? 0xf5b841 : 0x38bdf8,
        transparent: true,
        opacity: entry.hasNew ? 0.44 : 0.24,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const apron = new THREE.Mesh(entry.hasNew ? newPadApronGeo : padApronGeo, apronMat);
      apron.rotation.x = -Math.PI * 0.5;
      apron.position.y = 0.003;
      holder.add(apron);

      // Subtle 3D raised bevel relief plateau representing the highlighted city/state footprint
      const padMat = new THREE.MeshStandardMaterial({
        color: entry.hasNew ? 0x6e4712 : 0x164c74,
        emissive: new THREE.Color(entry.hasNew ? 0xf5b841 : 0x38bdf8),
        emissiveIntensity: entry.hasNew ? 0.45 : 0.26,
        metalness: 0.48,
        roughness: 0.34,
        transparent: true,
        opacity: entry.hasNew ? 0.90 : 0.78
      });
      const pad = new THREE.Mesh(entry.hasNew ? newPadGeo : padGeo, padMat);
      pad.position.y = padHeight * 0.5;
      holder.add(pad);

      // Crisp raised top edge rim defining the city/state footprint cleanly from orbit
      const padRimMat = new THREE.MeshBasicMaterial({
        color: entry.hasNew ? 0xfde68a : 0x7dd3fc,
        transparent: true,
        opacity: entry.hasNew ? 0.85 : 0.52,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const padRim = new THREE.Mesh(entry.hasNew ? newPadRimGeo : padRimGeo, padRimMat);
      padRim.rotation.x = -Math.PI * 0.5;
      padRim.position.y = padHeight + 0.001;
      holder.add(padRim);

      // Rotate flat blinking beacon circles to lie flush on TOP of the raised city plateau
      const backMat = new THREE.MeshBasicMaterial({
        color: 0x050811,
        transparent: true,
        opacity: entry.hasNew ? 0.88 : 0.74,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const back = new THREE.Mesh(entry.hasNew ? newBackGeo : dotBackGeo, backMat);
      back.rotation.x = -Math.PI * 0.5;
      back.position.y = topY + 0.001;
      holder.add(back);

      const coreMat = new THREE.MeshBasicMaterial({
        color: entry.hasNew ? 0xffe066 : 0x38bdf8,
        transparent: true,
        opacity: 1,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const core = new THREE.Mesh(entry.hasNew ? newCoreGeo : dotCoreGeo, coreMat);
      core.rotation.x = -Math.PI * 0.5;
      core.position.y = topY + 0.006;
      holder.add(core);

      const ringMat = new THREE.MeshBasicMaterial({
        color: entry.hasNew ? 0xff2e7a : 0x7dd3fc,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const ring = new THREE.Mesh(entry.hasNew ? newRingGeo : dotRingGeo, ringMat);
      ring.rotation.x = -Math.PI * 0.5;
      ring.position.y = topY + 0.004;
      holder.add(ring);

      let ring2 = null;
      let ring2Mat = null;
      let spireMat = null;
      if (entry.hasNew) {
        ring2Mat = new THREE.MeshBasicMaterial({
          color: 0xffe066,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthWrite: false
        });
        ring2 = new THREE.Mesh(newRing2Geo, ring2Mat);
        ring2.rotation.x = -Math.PI * 0.5;
        ring2.position.y = topY + 0.005;
        holder.add(ring2);

        spireMat = new THREE.MeshBasicMaterial({
          color: 0xffe066,
          transparent: true,
          opacity: 0.92
        });
        const spire = new THREE.Mesh(newSpireGeo, spireMat);
        spire.position.y = topY + 0.09;
        holder.add(spire);
      }

      const hit = new THREE.Mesh(dotHitGeo, new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.y = topY + 0.04;
      hit.userData = { markerIndex: idx };
      holder.add(hit);
      storyHitTargets.push(hit);

      // Clickable floating city / state / province label projected right above the raised marker
      let labelBtn = null;
      if (pinLayer) {
        labelBtn = document.createElement('button');
        labelBtn.type = 'button';
        labelBtn.className = 'story-pin-label' + (entry.hasNew ? ' is-new' : '');
        labelBtn.textContent = entry.shortName;
        labelBtn.title = `${entry.name}${entry.hasNew ? ' · Updated in last 6h' : ''} (${entry.stories.length})`;
        labelBtn.setAttribute(
          'aria-label',
          `${entry.name}${entry.hasNew ? ', new in 6h update' : ''}, ${entry.stories.length} ${entry.stories.length === 1 ? 'story' : 'stories'}`
        );
        labelBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          state.focusMode = true;
          state.focusLatLon = { lat: entry.lat, lon: entry.lon };
          const regIdx = REGIONS.findIndex((r) => r.name === entry.region);
          if (regIdx >= 0) {
            state.activeRegion = regIdx;
            onRegionChange(regIdx, REGIONS[regIdx]);
          }
          onStoryPinClick(entry);
        });
        pinLayer.appendChild(labelBtn);
      }

      storyDotsGroup.add(holder);
      storyMarkers.push({
        ...entry,
        phase: idx * 0.73,
        localNorm,
        topY,
        holder,
        apronMat,
        pad,
        padMat,
        padRimMat,
        backMat,
        core,
        coreMat,
        ring,
        ringMat,
        ring2,
        ring2Mat,
        spireMat,
        labelBtn
      });
      idx++;
    }

    // Connect global good-news nodes with luminous 3D orbital arcs
    buildStoryArcs(storyMarkers);
  }

  // Refractive 3D Signal Prism assembly (shown during #signal chapter)
  const prism = createSignalPrism(isSoftwareGl, isMobile);
  prism.group.position.set(0, -7, 0);
  prism.group.visible = false;
  scene.add(prism.group);

  if (!isSoftwareGl) {
    renderer.compile(scene, camera);
  }

  // Runtime state — starts facing Asia/Middle East/Africa/Australia (lon ~82°E)
  const startAngles = targetAnglesForRegion(18, 82);
  const state = {
    orbitPaused: false,
    motionEnabled: !reducedMotion,
    activeRegion: 3, // Asia-Pacific starts highlighted facing the user
    focusMode: false,
    focusLatLon: null,
    prismMode: 'signal',
    scrollP: 0,
    dragRotY: 0,
    dragRotX: 0,
    dragVelY: 0,
    dragVelX: 0,
    freeSpinY: startAngles.rotY,
    earthZoom: 1.0,
    isDragging: false,
    isPinching: false,
    dragMoved: false,
    pointerX: 0,
    pointerY: 0,
    downX: 0,
    downY: 0,
    lastPointerX: 0,
    lastPointerY: 0,
    disposed: false,
    contextLost: false
  };

  let curRotX = startAngles.rotX;
  let curRotY = startAngles.rotY;
  let curEarthOpacity = 1.0;

  const targetEarthPos = new THREE.Vector3(isMobile ? 0 : 1.38, isMobile ? -0.45 : -0.04, 0);
  let targetEarthScale = isMobile ? 0.90 : 1.18;
  let targetEarthOpacity = 1.0;
  const targetPrismPos = new THREE.Vector3(0, -7.2, -2);
  let targetPrismScale = 0.82;
  let targetCamZ = isMobile ? 7.6 : 7.3;

  // Cache frequently updated DOM elements once outside the rAF loop
  const heroStageEl = document.getElementById('heroGlobeStage');
  const zoomCtrlEl = document.getElementById('globeZoomControls');

  // Cache section bounds to avoid per-frame DOM reflow on mobile
  let sectionMetrics = [];
  const measureSections = () => {
    const ids = ['hero', 'regions', 'signal', 'feed', 'capabilities'];
    sectionMetrics = ids.map((id) => {
      const el = document.getElementById(id);
      if (!el) return { id, center: 0, height: 1 };
      const r = el.getBoundingClientRect();
      return { id, center: r.top + window.scrollY + r.height * 0.5, height: r.height };
    });
  };
  measureSections();

  const resize = () => {
    const w = window.innerWidth;
    const h = Math.max(window.innerHeight, 1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    measureSections();
  };
  resize();
  window.addEventListener('resize', resize);
  window.addEventListener('load', measureSections, { once: true });

  const onLost = (e) => {
    e.preventDefault();
    state.contextLost = true;
    onFallback();
  };
  const onRestored = () => {
    state.contextLost = false;
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  // Full 360° pointer drag-to-orbit + direct tap/click raycasting on 3D continent pins
  const onPointerDown = (e) => {
    if (state.isPinching) return;
    if (e.target.closest('button, a, input, select, textarea, dialog, .story-card, .filter-bar, .dock-bar, .globe-pin-label, .globe-zoom-controls')) return;
    if (curEarthOpacity < 0.15) return;
    state.isDragging = true;
    state.dragMoved = false;
    state.downX = e.clientX;
    state.downY = e.clientY;
    state.lastPointerX = e.clientX;
    state.lastPointerY = e.clientY;
    state.dragVelX = 0;
    state.dragVelY = 0;
    canvas.style.cursor = 'grabbing';
  };

  const onPointerMove = (e) => {
    const w = Math.max(window.innerWidth, 1);
    const h = Math.max(window.innerHeight, 1);
    state.pointerX = e.clientX / w - 0.5;
    state.pointerY = e.clientY / h - 0.5;
    if (!state.isDragging || state.isPinching) return;
    const dx = e.clientX - state.lastPointerX;
    const dy = e.clientY - state.lastPointerY;
    if (Math.hypot(e.clientX - state.downX, e.clientY - state.downY) > 6) {
      state.dragMoved = true;
    }
    state.lastPointerX = e.clientX;
    state.lastPointerY = e.clientY;
    state.dragRotY += dx * 0.0072;
    state.dragRotX = THREE.MathUtils.clamp(state.dragRotX + dy * 0.0048, -0.62, 0.62);
    state.dragVelY = dx * 0.0038;
    state.dragVelX = dy * 0.0024;
  };

  const onPointerUp = (e) => {
    if (!state.isDragging) return;
    state.isDragging = false;
    canvas.style.cursor = '';

    if (!state.dragMoved && !state.isPinching && earth.group.visible && curEarthOpacity > 0.3) {
      const rect = canvas.getBoundingClientRect();
      pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNDC, camera);

      // Prioritize blinking city/country story dots when tapped
      if (storyHitTargets.length > 0) {
        const storyHits = raycaster.intersectObjects(storyHitTargets, false);
        if (storyHits.length > 0) {
          const m = storyMarkers[storyHits[0].object.userData.markerIndex];
          if (m) {
            state.focusMode = true;
            state.focusLatLon = { lat: m.lat, lon: m.lon };
            const regIdx = REGIONS.findIndex((r) => r.name === m.region);
            if (regIdx >= 0) {
              state.activeRegion = regIdx;
              onRegionChange(regIdx, REGIONS[regIdx]);
            }
            onStoryPinClick(m);
            return;
          }
        }
      }

      const hits = raycaster.intersectObjects(hitTargets, false);
      if (hits.length > 0) {
        const idx = hits[0].object.userData.regionIndex;
        state.activeRegion = idx;
        state.focusMode = true;
        state.focusLatLon = null;
        onRegionChange(idx, REGIONS[idx]);
        onRegionClick(idx, REGIONS[idx]);
      }
    }
  };

  // Globe-ONLY Zoom: 2-finger pinch on touchscreens, double-tap toggle, and wheel over globe
  const MIN_EARTH_ZOOM = 0.75;
  const MAX_EARTH_ZOOM = 2.80;
  let lastPinchDist = 0;
  let lastTapAt = 0;
  let lastReportedZoom = 1.0;

  function setEarthZoom(next) {
    const clamped = THREE.MathUtils.clamp(next, MIN_EARTH_ZOOM, MAX_EARTH_ZOOM);
    state.earthZoom = clamped;
    if (Math.abs(clamped - lastReportedZoom) > 0.005) {
      lastReportedZoom = clamped;
      onZoomChange(clamped);
    }
    return clamped;
  }

  function touchDistance(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  function isPointerOverGlobe(clientX, clientY) {
    if (!earth.group.visible || curEarthOpacity < 0.22) return false;
    const rect = canvas.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);
    return raycaster.intersectObject(earth.earthMesh, false).length > 0;
  }

  const onTouchStart = (e) => {
    if (e.target.closest('button, a, input, select, textarea, dialog, .story-card, .filter-bar, .dock-bar, .globe-zoom-controls')) return;
    if (e.touches.length === 2 && earth.group.visible && curEarthOpacity > 0.20) {
      // Capture 2-finger gesture immediately so Android Chrome doesn't zoom the webpage
      if (e.cancelable) e.preventDefault();
      state.isPinching = true;
      state.isDragging = false;
      state.dragVelX = 0;
      state.dragVelY = 0;
      lastPinchDist = touchDistance(e.touches[0], e.touches[1]);
      return;
    }
    if (e.touches.length === 1 && earth.group.visible && curEarthOpacity > 0.3) {
      const now = performance.now();
      if (now - lastTapAt < 290 && isPointerOverGlobe(e.touches[0].clientX, e.touches[0].clientY)) {
        setEarthZoom(state.earthZoom > 1.3 ? 1.0 : 1.75);
        lastTapAt = 0;
      } else {
        lastTapAt = now;
      }
    }
  };

  const onTouchMove = (e) => {
    if (e.touches.length === 2 && earth.group.visible && curEarthOpacity > 0.20) {
      if (e.target.closest('dialog, .story-card, .filter-bar')) return;
      if (e.cancelable) e.preventDefault(); // Prevent browser page zoom — zoom ONLY the 3D Earth globe!
      const dist = touchDistance(e.touches[0], e.touches[1]);
      if (!state.isPinching) {
        state.isPinching = true;
        state.isDragging = false;
        lastPinchDist = dist;
        return;
      }
      if (lastPinchDist > 6) {
        const ratio = dist / lastPinchDist;
        setEarthZoom(state.earthZoom * Math.pow(ratio, 1.15));
      }
      lastPinchDist = dist;
    }
  };

  const onTouchEnd = (e) => {
    if (e.touches.length < 2) {
      state.isPinching = false;
      lastPinchDist = 0;
    }
  };

  const onWheel = (e) => {
    if (!earth.group.visible || curEarthOpacity < 0.28) return;
    if (e.ctrlKey || isPointerOverGlobe(e.clientX, e.clientY)) {
      if (e.target.closest('dialog, .story-card, .filter-bar, .chapter-panel, .hero-copy')) return;
      e.preventDefault();
      const delta = -e.deltaY * 0.0024;
      setEarthZoom(state.earthZoom * (1 + delta));
    }
  };

  const onDblClick = (e) => {
    if (e.target.closest('button, a, input, select, textarea, dialog, .story-card, .filter-bar, .dock-bar, .globe-zoom-controls')) return;
    if (isPointerOverGlobe(e.clientX, e.clientY)) {
      setEarthZoom(state.earthZoom > 1.3 ? 1.0 : 1.75);
    }
  };

  window.addEventListener('pointerdown', onPointerDown, { passive: true });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp, { passive: true });
  window.addEventListener('pointercancel', onPointerUp, { passive: true });
  window.addEventListener('touchstart', onTouchStart, { passive: false });
  window.addEventListener('touchmove', onTouchMove, { passive: false });
  window.addEventListener('touchend', onTouchEnd, { passive: true });
  window.addEventListener('touchcancel', onTouchEnd, { passive: true });
  window.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('dblclick', onDblClick);

  // Scroll progress tracking via GSAP ScrollTrigger
  const mainST = ScrollTrigger.create({
    trigger: document.body,
    start: 'top top',
    end: 'bottom bottom',
    scrub: 0.4,
    onUpdate: (self) => {
      state.scrollP = self.progress;
      onScrollProgress(self.progress);
    }
  });

  function screenYToWorldY(screenY, camZ) {
    const vh = Math.max(window.innerHeight, 1);
    const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camZ;
    const ndcY = 1 - (screenY / vh) * 2;
    return ndcY * halfH;
  }

  function computeStageTargets() {
    const vw = window.innerWidth;
    const mobile = vw <= 860;
    const vh = Math.max(window.innerHeight, 1);
    const midY = window.scrollY + vh * 0.5;

    let wHero = 0, wReg = 0, wSig = 0, wFeed = 0;
    for (const m of sectionMetrics) {
      const span = Math.max(m.height * 0.7, vh * 0.7);
      const w = THREE.MathUtils.clamp(1 - Math.abs(m.center - midY) / span, 0, 1);
      if (m.id === 'hero') wHero = w;
      else if (m.id === 'regions') wReg = w;
      else if (m.id === 'signal') wSig = w;
      else if (m.id === 'feed' || m.id === 'capabilities') wFeed = Math.max(wFeed, w);
    }
    const sum = Math.max(wHero + wReg + wSig + wFeed, 0.001);

    const heroCamZ = mobile ? 7.6 : 7.3;
    let mobileHeroY = 1.05;
    let mobileHeroScale = 0.88;
    let mobileHeroFade = 1.0;
    let stageBottomPx = 0;

    if (mobile && heroStageEl) {
      const sr = heroStageEl.getBoundingClientRect();
      stageBottomPx = sr.bottom;
      // Keep the globe centered right inside the unobstructed #heroGlobeStage box above the text!
      const centerY = sr.top + sr.height * 0.5;
      mobileHeroY = screenYToWorldY(centerY, heroCamZ);
      // Fill the mobile viewport boldly (~92% width/height) so Earth reads large & unmistakable by default!
      const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * heroCamZ;
      const halfW = halfH * (vw / vh);
      const maxWorldR = Math.min(halfW * 0.92, (sr.height / vh) * halfH * 0.92);
      mobileHeroScale = THREE.MathUtils.clamp(maxWorldR / EARTH_RADIUS, 0.58, 1.25);
      // Gently fade the hero globe if the stage scrolls past the top header before Regions starts
      mobileHeroFade = THREE.MathUtils.clamp((sr.bottom - 60) / Math.max(sr.height * 0.45, 1), 0, 1);
    }

    // Globe sits LARGE in the upper stage on mobile (zero overlap with hero copy!)
    // and floats large on the right side on desktop. Multiply ONLY the globe scale by user earthZoom!
    const ex = ((mobile ? 0.0 : 1.38) * wHero + (mobile ? 0.0 : -1.38) * wReg + (mobile ? 0.0 : -2.6) * wSig + 0.0 * wFeed) / sum;
    const ey = ((mobile ? mobileHeroY : -0.04) * wHero + (mobile ? 1.25 : 0.0) * wReg + (mobile ? 1.85 : 1.2) * wSig + 1.0 * wFeed) / sum;
    const ez = (0.0 * wHero + 0.25 * wReg + -2.8 * wSig + -4.5 * wFeed) / sum;
    const baseEsc = ((mobile ? mobileHeroScale : 1.18) * wHero + (mobile ? 0.78 : 1.02) * wReg + 0.46 * wSig + 0.22 * wFeed) / sum;

    targetEarthPos.set(ex, ey, ez);
    targetEarthScale = baseEsc * state.earthZoom;

    const rawOpacity = (1.0 * wHero + 1.0 * wReg + 0.24 * wSig + 0.0 * wFeed) / sum;
    const scrollFade = 1.0 - THREE.MathUtils.smoothstep(state.scrollP, 0.48, 0.78);
    const mobileTextClear = mobile && wHero > wReg ? Math.max(0.18, mobileHeroFade) : 1.0;
    targetEarthOpacity = Math.min(rawOpacity, scrollFade) * mobileTextClear;

    if (zoomCtrlEl) {
      const showZoom = targetEarthOpacity > 0.35;
      zoomCtrlEl.style.opacity = showZoom ? '1' : '0';
      zoomCtrlEl.style.pointerEvents = showZoom ? 'auto' : 'none';
      if (mobile && wHero > wReg && stageBottomPx > 0) {
        const ctrlTop = THREE.MathUtils.clamp(Math.round(stageBottomPx - 134), 68, Math.max(68, vh - 190));
        zoomCtrlEl.style.top = `${ctrlTop}px`;
      } else if (mobile) {
        zoomCtrlEl.style.top = `${Math.round(vh * 0.26)}px`;
      } else {
        zoomCtrlEl.style.top = '';
      }
    }

    if (wHero > 0.72 && !state.isDragging) {
      state.focusMode = false;
    }

    const py = wSig > 0.12 ? THREE.MathUtils.lerp(-6.8, mobile ? -0.6 : 0.0, Math.min(1, wSig * 1.45)) : -7.4;
    const pz = wSig > 0.12 ? THREE.MathUtils.lerp(-2.5, mobile ? -1.0 : 0.2, Math.min(1, wSig * 1.4)) : -2.5;
    targetPrismPos.set(mobile ? 0.0 : (wSig > 0.1 ? 1.65 : 2.2), py, pz);
    targetPrismScale = mobile ? 0.62 : 0.90;

    targetCamZ = heroCamZ * wHero / sum + (mobile ? 8.8 : 7.1) * wReg / sum + (mobile ? 8.8 : 7.4) * wSig / sum + 9.2 * wFeed / sum;

    prism.group.visible = wSig > 0.08 && wFeed < 0.72;
  }

  function updatePinLabels() {
    if (!pinLayer) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const layerOpacity = THREE.MathUtils.clamp((curEarthOpacity - 0.28) / 0.45, 0, 1);
    const placed = [];

    const overlapsAny = (x, y, bw, bh, pad = 4) => {
      const l1 = x - bw * 0.5 - pad;
      const r1 = x + bw * 0.5 + pad;
      const t1 = y - bh - pad;
      const b1 = y + pad;
      for (let k = 0; k < placed.length; k++) {
        const p = placed[k];
        if (l1 < p.r && r1 > p.l && t1 < p.b && b1 > p.t) return true;
      }
      return false;
    };

    const recordBox = (x, y, bw, bh) => {
      placed.push({ l: x - bw * 0.5, r: x + bw * 0.5, t: y - bh, b: y });
    };

    // 1. Project major region pins first (reserved space so city names never cover region pills)
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      if (!b.labelBtn) continue;

      if (!earth.group.visible || layerOpacity < 0.05) {
        b.labelBtn.style.opacity = '0';
        b.labelBtn.style.pointerEvents = 'none';
        continue;
      }

      b.holder.getWorldPosition(_worldPos);
      _worldNorm.copy(b.localNorm).applyQuaternion(earth.group.quaternion).normalize();
      _toCam.copy(camera.position).sub(_worldPos).normalize();

      const facing = _worldNorm.dot(_toCam);
      if (facing < 0.18) {
        b.labelBtn.style.opacity = '0';
        b.labelBtn.style.pointerEvents = 'none';
        continue;
      }

      _proj.copy(_worldPos).addScaledVector(_worldNorm, 0.24).project(camera);
      const rawX = (_proj.x * 0.5 + 0.5) * w;
      const rawY = (-_proj.y * 0.5 + 0.5) * h;
      const edgePad = w < 640 ? 54 : 68;
      const x = THREE.MathUtils.clamp(rawX, edgePad, Math.max(edgePad, w - edgePad));
      const y = THREE.MathUtils.clamp(rawY, 84, Math.max(84, h - 26));

      const fade = THREE.MathUtils.clamp((facing - 0.18) / 0.34, 0, 1) * layerOpacity;
      b.labelBtn.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      b.labelBtn.style.opacity = fade.toFixed(2);
      b.labelBtn.style.pointerEvents = fade > 0.35 ? 'auto' : 'none';
      b.labelBtn.classList.toggle('active', i === state.activeRegion);

      if (fade > 0.22) {
        recordBox(x, y, Math.max(66, b.region.label.length * 7 + 20), 30);
      }
    }

    // 2. Project city / state / province labels on blinking raised story plateaus (smart collision avoidance)
    if (!earth.group.visible || layerOpacity < 0.08) {
      for (let i = 0; i < storyMarkers.length; i++) {
        const btn = storyMarkers[i].labelBtn;
        if (btn) {
          btn.style.opacity = '0';
          btn.style.pointerEvents = 'none';
        }
      }
      return;
    }

    const candidates = [];
    for (let i = 0; i < storyMarkers.length; i++) {
      const m = storyMarkers[i];
      if (!m.labelBtn) continue;

      m.holder.getWorldPosition(_worldPos);
      _worldNorm.copy(m.localNorm).applyQuaternion(earth.group.quaternion).normalize();
      _toCam.copy(camera.position).sub(_worldPos).normalize();
      const facing = _worldNorm.dot(_toCam);

      if (facing < 0.28) {
        m.labelBtn.style.opacity = '0';
        m.labelBtn.style.pointerEvents = 'none';
        continue;
      }

      // Anchor label just above the raised plateau & beacon tip
      _proj.copy(_worldPos).addScaledVector(_worldNorm, m.hasNew ? 0.22 : 0.11).project(camera);
      const rawX = (_proj.x * 0.5 + 0.5) * w;
      const rawY = (-_proj.y * 0.5 + 0.5) * h;

      if (rawX < 28 || rawX > w - 28 || rawY < 72 || rawY > h - 32) {
        m.labelBtn.style.opacity = '0';
        m.labelBtn.style.pointerEvents = 'none';
        continue;
      }

      candidates.push({
        m,
        facing,
        rawX,
        rawY,
        // Prioritize new 6-hour updates first, then cities with more stories, then front-facing markers
        priority: (m.hasNew ? 10 : 0) + Math.min(3, m.stories.length * 0.6) + facing * 2.2
      });
    }

    candidates.sort((a, b) => b.priority - a.priority);

    const zoomedIn = state.earthZoom >= 1.32;
    const maxVisible = w < 640 ? (zoomedIn ? 10 : 5) : (zoomedIn ? 14 : 8);
    let shown = 0;

    for (let i = 0; i < candidates.length; i++) {
      const { m, facing, rawX, rawY } = candidates[i];
      const estW = Math.max(52, m.shortName.length * (w < 640 ? 6.2 : 6.8) + 22);
      const estH = 22;
      const edgePad = estW * 0.5 + 8;
      const x = THREE.MathUtils.clamp(rawX, edgePad, Math.max(edgePad, w - edgePad));
      const y = THREE.MathUtils.clamp(rawY, 78, Math.max(78, h - 30));

      if (shown >= maxVisible || overlapsAny(x, y, estW, estH, w < 640 ? 5 : 4)) {
        m.labelBtn.style.opacity = '0';
        m.labelBtn.style.pointerEvents = 'none';
        continue;
      }

      const fade = THREE.MathUtils.clamp((facing - 0.28) / 0.28, 0, 1) * layerOpacity;
      m.labelBtn.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      m.labelBtn.style.opacity = fade.toFixed(2);
      m.labelBtn.style.pointerEvents = fade > 0.35 ? 'auto' : 'none';
      recordBox(x, y, estW, estH);
      shown++;
    }
  }

  let frameId = 0;
  let lastNow = performance.now();
  let elapsed = 0;

  function afterDraw(cb) {
    const gl = renderer.getContext();
    if (!gl || typeof gl.fenceSync !== 'function') {
      frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (state.disposed) return;
      const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (st === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  }

  function tick(now = performance.now()) {
    if (state.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;

    if (state.motionEnabled) elapsed += dt;

    computeStageTargets();

    // Gentle orbital float bobbing gives unmistakable floating 3D presence
    const floatY = state.motionEnabled ? Math.sin(elapsed * 1.1) * 0.08 : 0;

    earth.group.position.x = THREE.MathUtils.damp(earth.group.position.x, targetEarthPos.x, 4.5, dt);
    earth.group.position.y = THREE.MathUtils.damp(earth.group.position.y, targetEarthPos.y + floatY, 4.5, dt);
    earth.group.position.z = THREE.MathUtils.damp(earth.group.position.z, targetEarthPos.z, 4.5, dt);
    const nextEsc = THREE.MathUtils.damp(earth.group.scale.x, targetEarthScale, state.isPinching ? 16.0 : 10.5, dt);
    earth.group.scale.setScalar(nextEsc);

    curEarthOpacity = THREE.MathUtils.damp(curEarthOpacity, targetEarthOpacity, 5.2, dt);
    earth.setOpacity(curEarthOpacity);

    // True full-360° continuous rotation + smooth drag inertia + crisp region focus
    if (!state.isDragging) {
      state.dragRotY += state.dragVelY;
      state.dragRotX = THREE.MathUtils.clamp(state.dragRotX + state.dragVelX, -0.62, 0.62);
      state.dragVelY *= Math.exp(-5.0 * dt);
      state.dragVelX *= Math.exp(-5.0 * dt);

      if (!state.orbitPaused && state.motionEnabled && !state.focusMode) {
        state.freeSpinY += dt * 0.24;
      }
    }

    const activeReg = REGIONS[state.activeRegion];
    const focusTarget = state.focusLatLon || activeReg;
    const desired = targetAnglesForRegion(focusTarget.lat, focusTarget.lon);
    if (state.focusMode) {
      curRotX = THREE.MathUtils.damp(curRotX, desired.rotX + state.dragRotX, 3.6, dt);
      curRotY = THREE.MathUtils.damp(curRotY, desired.rotY + state.dragRotY, 3.4, dt);
      state.freeSpinY = curRotY - state.dragRotY;
    } else {
      curRotX = THREE.MathUtils.damp(curRotX, 0.20 + state.dragRotX, 3.0, dt);
      curRotY = THREE.MathUtils.damp(curRotY, state.freeSpinY + state.dragRotY, 4.5, dt);
    }

    earth.group.rotation.x = curRotX;
    earth.group.rotation.y = curRotY;
    earth.setTime(elapsed, !state.orbitPaused && state.motionEnabled);

    // Animate blinking story dots + subtle breathing relief glow on raised city/state plateaus
    for (let i = 0; i < storyMarkers.length; i++) {
      const m = storyMarkers[i];
      if (m.hasNew) {
        const wave = state.motionEnabled ? ((elapsed * 1.15 + m.phase) % 1) : 0.35;
        const wave2 = state.motionEnabled ? ((elapsed * 1.15 + m.phase + 0.5) % 1) : 0.65;
        const blink = state.motionEnabled ? (0.55 + 0.45 * Math.sin(elapsed * 7.2 + m.phase)) : 1;
        m.apronMat.opacity = (0.30 + blink * 0.24) * curEarthOpacity;
        m.padMat.emissiveIntensity = 0.32 + blink * 0.32;
        m.padMat.opacity = 0.90 * curEarthOpacity;
        m.padRimMat.opacity = (0.62 + blink * 0.34) * curEarthOpacity;
        m.coreMat.opacity = blink * curEarthOpacity;
        m.core.scale.setScalar(0.95 + blink * 0.30);
        m.ring.scale.setScalar(0.85 + wave * 2.15);
        m.ringMat.opacity = (1 - wave) * 0.95 * curEarthOpacity;
        if (m.ring2 && m.ring2Mat) {
          m.ring2.scale.setScalar(0.8 + wave2 * 1.75);
          m.ring2Mat.opacity = (1 - wave2) * 0.9 * curEarthOpacity;
        }
        if (m.spireMat) {
          m.spireMat.opacity = (0.55 + 0.45 * blink) * curEarthOpacity;
        }
        m.backMat.opacity = 0.88 * curEarthOpacity;
      } else {
        const wave = state.motionEnabled ? ((elapsed * 0.48 + m.phase) % 1) : 0.3;
        const blink = state.motionEnabled ? (0.48 + 0.52 * Math.sin(elapsed * 2.8 + m.phase)) : 0.85;
        m.apronMat.opacity = (0.18 + blink * 0.12) * curEarthOpacity;
        m.padMat.emissiveIntensity = 0.20 + blink * 0.16;
        m.padMat.opacity = 0.78 * curEarthOpacity;
        m.padRimMat.opacity = (0.38 + blink * 0.26) * curEarthOpacity;
        m.coreMat.opacity = blink * curEarthOpacity;
        m.core.scale.setScalar(0.9 + blink * 0.16);
        m.ring.scale.setScalar(0.85 + wave * 1.35);
        m.ringMat.opacity = (1 - wave) * 0.72 * curEarthOpacity;
        m.backMat.opacity = 0.74 * curEarthOpacity;
      }
    }

    // Animate luminous 3D story arcs & traveling light comets
    for (let i = 0; i < storyArcs.length; i++) {
      const a = storyArcs[i];
      a.tubeMat.uniforms.uTime.value = state.motionEnabled ? elapsed : 0.25;
      a.tubeMat.uniforms.uOpacity.value = curEarthOpacity;
      a.coreMat.opacity = 0.36 * curEarthOpacity;
      a.cometMat.opacity = 0.95 * curEarthOpacity;
      a.haloMat.opacity = 0.34 * curEarthOpacity;
      const t = state.motionEnabled ? ((elapsed * a.speed + a.phase) % 1) : ((0.25 * a.speed + a.phase) % 1);
      a.curve.getPointAt(t, a.comet.position);
      const edgeScale = Math.sin(t * Math.PI);
      a.comet.scale.setScalar(0.55 + edgeScale * 0.75);
    }

    // Beacon pulse
    for (let i = 0; i < beacons.length; i++) {
      const b = beacons[i];
      const active = i === state.activeRegion;
      const pulse = active && state.motionEnabled ? (1 + Math.sin(elapsed * 3.0) * 0.26) : 1;
      b.ring.scale.setScalar(active ? 1.5 * pulse : 0.9);
      b.ringMat.color.setHex(active ? 0xf5b841 : 0x38bdf8);
      b.spireMat.color.setHex(active ? 0xf5b841 : 0x38bdf8);
      b.tipMat.color.setHex(active ? 0xfde68a : 0x7dd3fc);
      b.tip.scale.setScalar(active ? 1.25 : 0.85);
    }

    prism.group.position.x = THREE.MathUtils.damp(prism.group.position.x, targetPrismPos.x, 4.2, dt);
    prism.group.position.y = THREE.MathUtils.damp(prism.group.position.y, targetPrismPos.y, 4.2, dt);
    prism.group.position.z = THREE.MathUtils.damp(prism.group.position.z, targetPrismPos.z, 4.2, dt);
    prism.group.scale.setScalar(THREE.MathUtils.damp(prism.group.scale.x, targetPrismScale, 4.2, dt));
    if (prism.group.visible) {
      prism.update(elapsed, dt, state.prismMode);
    }

    if (galaxyBgEl) {
      // Gently soften the Milky Way photo behind lower reading chapters (GPU-composited opacity only)
      const bgAlpha = THREE.MathUtils.lerp(1.0, 0.56, THREE.MathUtils.smoothstep(state.scrollP, 0.45, 0.85));
      galaxyBgEl.style.opacity = bgAlpha.toFixed(2);
    }

    for (let i = 0; i < starLayers.length; i++) {
      if (state.motionEnabled) {
        starLayers[i].rotation.y = elapsed * (i + 1) * 0.008;
      }
    }

    camera.position.z = THREE.MathUtils.damp(camera.position.z, targetCamZ, 3.8, dt);
    camera.position.x = THREE.MathUtils.damp(camera.position.x, state.pointerX * 0.3, 3.0, dt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, -state.pointerY * 0.2, 3.0, dt);
    camera.lookAt(0, 0, 0);

    updatePinLabels();

    if (!state.contextLost && document.visibilityState !== 'hidden') {
      renderer.render(scene, camera);
    }

    // Throttle GPU/CPU heavily when tab is hidden or both hero 3D assemblies are off-screen
    const heavy3DVisible = earth.group.visible || prism.group.visible;
    if (isSoftwareGl) afterDraw(() => tick(performance.now()));
    else if (document.visibilityState === 'hidden') frameId = window.setTimeout(() => tick(performance.now()), 300);
    else if (!heavy3DVisible) frameId = window.setTimeout(() => tick(performance.now()), 80);
    else frameId = requestAnimationFrame(tick);
  }

  frameId = requestAnimationFrame(tick);

  return {
    setStoryMarkers(stories) {
      buildStoryMarkers(stories);
    },
    setRegion(index) {
      const next = ((index % REGIONS.length) + REGIONS.length) % REGIONS.length;
      state.activeRegion = next;
      state.focusMode = true;
      state.focusLatLon = null;
      state.dragRotX = 0;
      state.dragRotY = 0;
      onRegionChange(next, REGIONS[next]);
    },
    nextRegion() {
      this.setRegion(state.activeRegion + 1);
      return state.activeRegion;
    },
    toggleOrbit() {
      state.orbitPaused = !state.orbitPaused;
      if (!state.orbitPaused) {
        state.focusMode = false;
        state.focusLatLon = null;
      }
      return state.orbitPaused;
    },
    toggleMotion() {
      state.motionEnabled = !state.motionEnabled;
      return state.motionEnabled;
    },
    setPrismMode(mode) {
      state.prismMode = mode === 'noise' ? 'noise' : 'signal';
      return state.prismMode;
    },
    refreshLayout() {
      measureSections();
    },
    zoomBy(delta) {
      return setEarthZoom(state.earthZoom + delta);
    },
    setZoom(val) {
      return setEarthZoom(Number(val) || 1.0);
    },
    getZoom() {
      return state.earthZoom;
    },
    resetCamera() {
      state.dragRotX = 0;
      state.dragRotY = 0;
      state.dragVelX = 0;
      state.dragVelY = 0;
      setEarthZoom(1.0);
      state.focusMode = false;
      state.focusLatLon = null;
      state.orbitPaused = false;
      state.activeRegion = 3;
      state.freeSpinY = startAngles.rotY;
      onRegionChange(3, REGIONS[3]);
    },
    dispose() {
      state.disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      clearTimeout(deferredEnvTimer);
      envTexture?.dispose();
      mainST.kill();
      window.removeEventListener('resize', resize);
      window.removeEventListener('load', measureSections);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('dblclick', onDblClick);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      clearStoryMarkers();
      territoryGlowTex.dispose();
      padGeo.dispose();
      padRimGeo.dispose();
      padApronGeo.dispose();
      newPadGeo.dispose();
      newPadRimGeo.dispose();
      newPadApronGeo.dispose();
      dotBackGeo.dispose();
      dotCoreGeo.dispose();
      dotRingGeo.dispose();
      newBackGeo.dispose();
      newCoreGeo.dispose();
      newRingGeo.dispose();
      newRing2Geo.dispose();
      dotHitGeo.dispose();
      newSpireGeo.dispose();
      arcCometGeo.dispose();
      arcHaloGeo.dispose();
      beacons.forEach((b) => b.labelBtn?.remove());
      earth.dispose();
      prism.dispose();
      bokehTex.dispose();
      for (const layer of starLayers) {
        layer.geometry.dispose();
        layer.material.dispose();
      }
      renderer.dispose();
    }
  };
}
