// Landing hero in WebGL: the Atreid dome resting on real water under a physical sky. Every buoy is an agent from the
// Line, orbiting the dome and moored to it by a braided rope (3D verlet). Grab a buoy and pull: the rope tints by
// tension band (slack, taut, strained) and snaps past the limit, then the agent is reeled in and moored again. Proof
// beads run down the ropes into the dome. Loaded on demand by Hero.tsx; Hero falls back to the 2D canvas when WebGL is
// missing, software rendered or too slow.
import {
  ACESFilmicToneMapping, AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Color, DataTexture,
  DirectionalLight, Group, LatheGeometry, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, NormalBlending,
  MeshPhysicalMaterial, MeshStandardMaterial, PCFSoftShadowMap, PerspectiveCamera, Plane, PlaneGeometry, PMREMGenerator,
  Points, PointsMaterial, Raycaster, RepeatWrapping, RingGeometry, Scene, SphereGeometry, Sprite, SpriteMaterial,
  SRGBColorSpace, Texture, TorusGeometry, Vector2, Vector3, WebGLRenderer, RGBAFormat,
} from "three";
import { Water } from "three/examples/jsm/objects/Water.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";

type Band = "slack" | "taut" | "strained" | "snapped";
export type HeroOpts = {
  canvas: HTMLCanvasElement; host: HTMLElement; labels: HTMLElement; names: string[];
  bandLabels: Record<Band, string>; proofLabel: string; reduced: boolean;
  onReady: () => void; onFail: () => void;
};

const R = 1.6; // dome radius
const N = 24; // rope segments
const RAD = 7; // rope radial segments
const ROPE_R = 0.019;
const LIMITS = { taut: 1.0, strained: 1.14, snapped: 1.32 };
const BAND_HEX: Record<Band, string> = { slack: "#4FD8B6", taut: "#2BB596", strained: "#E9B45A", snapped: "#E06A5A" };
const ORB_HEX = ["#5FE0C3", "#B9B4F0", "#F4BE96", "#A9DDF2", "#97E2C4", "#F2A9BC", "#F7DD8E", "#8FD3E8"];
const OMEGA = (Math.PI * 2) / 140000;
const ORBIT_X = 2.75, ORBIT_Z = 2.25;

type Agent = {
  name: string; phi0: number; el: number; ph: number; size: number;
  group: Group; ring: Mesh; eye: Mesh; cleat: Mesh;
  home: Vector3; pos: Vector3; vel: Vector3; anchor: Vector3; z: number;
  p: Vector3[]; o: Vector3[]; seg: number; geo: BufferGeometry; rope: Mesh; mat: MeshStandardMaterial;
  state: "tied" | "snapped" | "retie"; t: number; label: number; hover: number; hidden: boolean;
  sx: number; sy: number; sr: number;
  nameEl: HTMLDivElement; pillEl: HTMLDivElement; pillText: string;
};

/** Tileable water normals from a sum of integer-frequency waves, so the texture repeats without seams. */
function waterNormals(): DataTexture {
  const S = 256, d = new Uint8Array(S * S * 4);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const waves: [number, number, number, number][] = [];
  for (let i = 0; i < 48; i++) {
    const ang = rnd() * Math.PI * 2, f = 1 + Math.floor(rnd() * rnd() * 18);
    const kx = Math.round(Math.cos(ang) * f), ky = Math.round(Math.sin(ang) * f);
    if (!kx && !ky) continue;
    waves.push([kx, ky, 1 / Math.pow(Math.hypot(kx, ky), 1.15), rnd() * Math.PI * 2]);
  }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let gx = 0, gy = 0;
    const u = x / S, v = y / S;
    for (const [kx, ky, a, ph] of waves) {
      const c = Math.cos(Math.PI * 2 * (kx * u + ky * v) + ph) * a * Math.PI * 2;
      gx += c * kx; gy += c * ky;
    }
    let nx = -gx * 0.028, ny = -gy * 0.028, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const i = (y * S + x) * 4;
    d[i] = (nx * 0.5 + 0.5) * 255; d[i + 1] = (ny * 0.5 + 0.5) * 255; d[i + 2] = (nz * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  const t = new DataTexture(d, S, S, RGBAFormat);
  t.wrapS = t.wrapT = RepeatWrapping; t.magFilter = LinearFilter; t.minFilter = LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Braided rope: four strands twisting along the length, used as colour and bump. */
function ropeTexture(): CanvasTexture {
  const c = document.createElement("canvas"); c.width = 64; c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#f3efe6"; g.fillRect(0, 0, 64, 128);
  for (let k = -4; k < 12; k++) {
    const y0 = k * 16;
    const lg = g.createLinearGradient(0, y0, 0, y0 + 16);
    lg.addColorStop(0, "rgba(120,110,95,.55)"); lg.addColorStop(0.25, "rgba(255,255,255,.0)"); lg.addColorStop(0.6, "rgba(255,255,255,.35)"); lg.addColorStop(1, "rgba(120,110,95,.55)");
    g.save(); g.translate(0, y0); g.transform(1, 0.5, 0, 1, 0, 0); g.fillStyle = lg; g.fillRect(0, 0, 64, 16); g.restore();
  }
  for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(90,80,70,${(Math.random() * 0.08).toFixed(3)})`; g.fillRect(Math.random() * 64, Math.random() * 128, 1, 3); }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping; t.colorSpace = SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function softDot(): Texture {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const rg = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  rg.addColorStop(0, "rgba(255,255,255,1)"); rg.addColorStop(0.3, "rgba(255,255,255,.6)"); rg.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = rg; g.fillRect(0, 0, 64, 64);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace;
  return t;
}

/** The dome: a sphere sunk into the water, with three shallow grooves in its lower half (the lines of the mark). */
const GROOVES = [0.11, 0.2, 0.29].map((k) => k * R);
function domeGeometry(): LatheGeometry {
  const pts: Vector2[] = [];
  const steps = 420;
  for (let i = 0; i <= steps; i++) {
    const y = -0.3 * R + (i / steps) * 1.3 * R;
    let r = Math.sqrt(Math.max(0, R * R - y * y));
    for (const g of GROOVES) { const q = (y - g) / (0.026 * R); if (Math.abs(q) < 1) r -= 0.016 * R * (0.5 + 0.5 * Math.cos(q * Math.PI)); }
    pts.push(new Vector2(Math.max(r, 1e-4), y));
  }
  return new LatheGeometry(pts, 220);
}

export function mountHero(o: HeroOpts): () => void {
  const { canvas, host, labels } = o;
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  } catch { o.onFail(); return () => undefined; }
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  let dpr = Math.min(window.devicePixelRatio || 1, 1.75);
  renderer.setPixelRatio(dpr);

  const scene = new Scene();
  const camera = new PerspectiveCamera(30, 1, 0.5, 20000);
  const CAM = new Vector3(0, 1.9, 12.5), TARGET = new Vector3(0, 1.0, 0);
  camera.position.copy(CAM); camera.lookAt(TARGET);

  // Sky and environment light from the same sky, so reflections match what is on screen.
  const sky = new Sky(); sky.scale.setScalar(10000);
  const sun = new Vector3();
  const pmrem = new PMREMGenerator(renderer);
  const envScene = new Scene();
  let envRT: ReturnType<PMREMGenerator["fromScene"]> | null = null;

  const water = new Water(new PlaneGeometry(10000, 10000), {
    textureWidth: 512, textureHeight: 512, waterNormals: waterNormals(), sunDirection: new Vector3(), sunColor: 0xffffff,
    waterColor: 0x0e5a52, distortionScale: 1.3, fog: false,
  });
  water.rotation.x = -Math.PI / 2;
  (water.material.uniforms.size as { value: number }).value = 2.0;
  scene.add(water);

  const key = new DirectionalLight(0xffffff, 2.2);
  key.position.set(-7, 9, 9);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -6; key.shadow.camera.right = 6; key.shadow.camera.top = 6; key.shadow.camera.bottom = -6;
  key.shadow.camera.near = 1; key.shadow.camera.far = 40;
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
  scene.add(key);
  const sunLight = new DirectionalLight(0xfff1dd, 1.4);
  scene.add(sunLight);

  // The dome, its glowing inlays and a brass waterline band.
  const domeMat = new MeshPhysicalMaterial({
    color: new Color("#47D3B0"), roughness: 0.16, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.035,
    sheen: 0.35, sheenColor: new Color("#E9FFF8"), sheenRoughness: 0.4, iridescence: 0.12, iridescenceIOR: 1.25,
    emissive: new Color("#2BB596"), emissiveIntensity: 0.04,
  });
  const dome = new Mesh(domeGeometry(), domeMat);
  dome.receiveShadow = true; dome.castShadow = false;
  scene.add(dome);
  const inlayMat = new MeshBasicMaterial({ color: new Color("#DFFFF5"), transparent: true, opacity: 0.85 });
  GROOVES.forEach((g) => {
    const r = Math.sqrt(R * R - g * g) - 0.0152 * R;
    const m = new Mesh(new TorusGeometry(r, 0.0055, 8, 220), inlayMat);
    m.rotation.x = Math.PI / 2; m.position.y = g; scene.add(m);
  });
  const metal = new MeshStandardMaterial({ color: new Color("#E8EEF0"), metalness: 1, roughness: 0.22 });
  const brass = new MeshStandardMaterial({ color: new Color("#D9C08A"), metalness: 1, roughness: 0.28 });
  // contact shade and a thin bright meniscus where the dome meets the water
  const shade = (() => {
    const c = document.createElement("canvas"); c.width = 256; c.height = 1;
    const g = c.getContext("2d")!;
    const lg = g.createLinearGradient(0, 0, 256, 0);
    lg.addColorStop(0, "rgba(4,40,40,.55)"); lg.addColorStop(0.25, "rgba(4,40,40,.22)"); lg.addColorStop(1, "rgba(4,40,40,0)");
    g.fillStyle = lg; g.fillRect(0, 0, 256, 1);
    const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace;
    return t;
  })();
  const shadeGeo = new RingGeometry(R * 0.99, R * 1.55, 160, 1);
  { // map u along the radius so the gradient runs outward
    const uv = shadeGeo.attributes.uv as BufferAttribute, ps = shadeGeo.attributes.position as BufferAttribute;
    for (let i = 0; i < uv.count; i++) { const r = Math.hypot(ps.getX(i), ps.getY(i)); uv.setXY(i, (r - R * 0.99) / (R * 0.56), 0.5); }
  }
  const contact = new Mesh(shadeGeo, new MeshBasicMaterial({ map: shade, transparent: true, depthWrite: false }));
  contact.rotation.x = -Math.PI / 2; contact.position.y = 0.006; scene.add(contact);
  const meniscus = new Mesh(new TorusGeometry(R * 1.012, 0.009, 8, 240), new MeshBasicMaterial({ color: new Color("#F2FFFB"), transparent: true, opacity: 0.55 }));
  meniscus.rotation.x = Math.PI / 2; meniscus.position.y = 0.004; scene.add(meniscus);
  const band = new Mesh(new TorusGeometry(R * 0.998, 0.022, 14, 240), brass);
  band.rotation.x = Math.PI / 2; band.position.y = 0.012; scene.add(band);

  // Agents: glossy buoys with a metal band and an eyelet, moored by braided ropes to cleats on the dome.
  const ropeTex = ropeTexture();
  const dot = softDot();
  const list = o.names.length ? o.names : ["Agent"];
  let mobile = false;
  const agents: Agent[] = [];
  const bodies: MeshPhysicalMaterial[] = [];
  const buildAgents = () => {
    for (const a of agents) { scene.remove(a.group, a.rope, a.cleat); a.geo.dispose(); a.mat.dispose(); a.nameEl.remove(); a.pillEl.remove(); }
    agents.length = 0; bodies.length = 0;
    const n = Math.min(mobile ? 6 : 8, Math.max(5, list.length));
    for (let i = 0; i < n; i++) {
      const col = new Color(ORB_HEX[i % ORB_HEX.length]);
      const size = (mobile ? 0.3 : 0.25) + ((i * 0.37) % 1) * 0.11;
      const group = new Group();
      const body = new Mesh(new SphereGeometry(size, 48, 32), new MeshPhysicalMaterial({
        color: col, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06, sheen: 0.6, sheenColor: new Color("#ffffff"), sheenRoughness: 0.45,
        iridescence: 0.2, iridescenceIOR: 1.3, emissive: col, emissiveIntensity: dusk ? 0.22 : 0,
      }));
      bodies.push(body.material as MeshPhysicalMaterial);
      body.castShadow = true;
      const ring = new Mesh(new TorusGeometry(size * 1.012, size * 0.075, 16, 96), metal);
      ring.rotation.x = Math.PI / 2 + 0.28; ring.rotation.y = 0.35; ring.castShadow = true;
      const cap = new Mesh(new SphereGeometry(size * 0.16, 24, 16), metal);
      cap.position.y = size * 0.98;
      group.add(body, ring, cap);
      scene.add(group);
      const eye = new Mesh(new TorusGeometry(size * 0.16, size * 0.045, 10, 32), metal);
      group.add(eye);
      const cleat = new Mesh(new TorusGeometry(0.05, 0.014, 10, 32), brass);
      scene.add(cleat);
      const pts = Array.from({ length: N + 1 }, () => new Vector3());
      const geo = new BufferGeometry();
      const vc = (N + 1) * (RAD + 1);
      geo.setAttribute("position", new BufferAttribute(new Float32Array(vc * 3), 3));
      geo.setAttribute("normal", new BufferAttribute(new Float32Array(vc * 3), 3));
      geo.setAttribute("uv", new BufferAttribute(new Float32Array(vc * 2), 2));
      const idx: number[] = [];
      for (let s = 0; s < N; s++) for (let j = 0; j < RAD; j++) {
        const a0 = s * (RAD + 1) + j, b0 = a0 + RAD + 1;
        idx.push(a0, b0, a0 + 1, b0, b0 + 1, a0 + 1);
      }
      geo.setIndex(idx);
      const mat = new MeshStandardMaterial({ map: ropeTex, bumpMap: ropeTex, bumpScale: 1.2, roughness: 0.85, metalness: 0, color: new Color("#ffffff"), transparent: true });
      const rope = new Mesh(geo, mat);
      rope.frustumCulled = false; rope.castShadow = true;
      scene.add(rope);
      const nameEl = document.createElement("div"); nameEl.className = "hl"; nameEl.textContent = list[i % list.length];
      const pillEl = document.createElement("div"); pillEl.className = "hl hlp"; pillEl.style.opacity = "0";
      labels.append(nameEl, pillEl);
      const a: Agent = {
        name: list[i % list.length], phi0: (i / n) * Math.PI * 2 + 0.5, el: 0.25 + ((i * 0.618) % 1) * 0.75, ph: i * 1.7, size,
        group, ring, eye, cleat, home: new Vector3(), pos: new Vector3(), vel: new Vector3(), anchor: new Vector3(), z: 0,
        p: pts, o: pts.map((v) => v.clone()), seg: 0, geo, rope, mat, state: "tied", t: 0, label: 0, hover: 0, hidden: false,
        sx: 0, sy: 0, sr: 0, nameEl, pillEl, pillText: "",
      };
      place(a, 0); a.pos.copy(a.home);
      for (let k = 0; k <= N; k++) { a.p[k].lerpVectors(a.anchor, a.pos, k / N); a.o[k].copy(a.p[k]); }
      a.seg = (a.anchor.distanceTo(a.home) * 1.012) / N;
      agents.push(a);
    }
    for (let i = 0; i < 120; i++) step(16, 0);
  };

  let yaw = 0;
  const place = (a: Agent, t: number) => {
    const phi = a.phi0 + t * OMEGA + yaw;
    const x = Math.cos(phi) * ORBIT_X, z = Math.sin(phi) * ORBIT_Z;
    const y = 0.7 + a.el * 1.75 + Math.sin(t / 2100 + a.ph) * 0.07;
    a.home.set(x, y, z); a.z = z;
    // cleat on the dome, facing the agent, never below the waterline band
    const d = new Vector3(x, Math.max(0.18, y * 0.55), z).normalize();
    a.anchor.copy(d).multiplyScalar(R * 1.004);
  };

  // Effects: proof beads, rings on the water, sparks, drifting motes.
  type Pulse = { a: Agent; k: number; s: Sprite; b: Mesh };
  const pulses: Pulse[] = [];
  const beadGeo = new SphereGeometry(0.035, 16, 12);
  const beadMat = new MeshBasicMaterial({ color: new Color(3.2, 3.6, 3.4) });
  const glowMat = new SpriteMaterial({ map: dot, color: new Color("#7DF0D4"), blending: AdditiveBlending, depthWrite: false, transparent: true });
  type Ring = { m: Mesh; t: number; life: number; from: number; to: number };
  const rings: Ring[] = [];
  const ringGeo = new RingGeometry(0.96, 1, 128);
  const addRing = (x: number, z: number, from: number, to: number, life: number, color: string) => {
    const m = new Mesh(ringGeo, new MeshBasicMaterial({ color: new Color(color), transparent: true, opacity: 0.7, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.set(x, 0.015, z); scene.add(m);
    rings.push({ m, t: 0, life, from, to });
  };
  const SPARKS = 36;
  const sparkGeo = new BufferGeometry();
  sparkGeo.setAttribute("position", new BufferAttribute(new Float32Array(SPARKS * 3), 3));
  const sparkVel = Array.from({ length: SPARKS }, () => new Vector3());
  let sparkT = 9999;
  const sparkMat = new PointsMaterial({ map: dot, color: new Color(BAND_HEX.snapped), size: 0.09, transparent: true, depthWrite: false, blending: AdditiveBlending });
  const sparks = new Points(sparkGeo, sparkMat); sparks.frustumCulled = false; scene.add(sparks);
  const MOTES = 70;
  const moteGeo = new BufferGeometry();
  const mp = new Float32Array(MOTES * 3);
  for (let i = 0; i < MOTES; i++) { mp[i * 3] = (Math.random() - 0.5) * 14; mp[i * 3 + 1] = 0.3 + Math.random() * 4.2; mp[i * 3 + 2] = -5 + Math.random() * 8; }
  moteGeo.setAttribute("position", new BufferAttribute(mp, 3));
  const moteMat = new PointsMaterial({ map: dot, size: 0.06, transparent: true, depthWrite: false, opacity: 0.55 });
  const motes = new Points(moteGeo, moteMat); motes.frustumCulled = false; scene.add(motes);
  let domeFlash = 0;

  let frames = 0, slow = 0, stage = 0, prev = 0, strikes = 0;
  // Theme: soft morning or dusk. The sky, water, lights and environment all change together.
  let dusk = false;
  const applyTheme = () => {
    dusk = document.body.classList.contains("dusk");
    const u = sky.material.uniforms as Record<string, { value: number | Vector3 }>;
    const elev = dusk ? 2.2 : 11, az = dusk ? 166 : 200;
    u.turbidity.value = dusk ? 7 : 1.6; u.rayleigh.value = dusk ? 2.6 : 0.42;
    u.mieCoefficient.value = dusk ? 0.006 : 0.0025; u.mieDirectionalG.value = dusk ? 0.86 : 0.8;
    sun.setFromSphericalCoords(1, ((90 - elev) * Math.PI) / 180, (az * Math.PI) / 180);
    (u.sunPosition.value as Vector3).copy(sun);
    (water.material.uniforms.sunDirection.value as Vector3).copy(sun).normalize();
    (water.material.uniforms.waterColor.value as Color).set(dusk ? "#06222A" : "#1B7B6E");
    (water.material.uniforms.sunColor.value as Color).set(dusk ? "#FFC28A" : "#FFFFFF");
    renderer.toneMappingExposure = dusk ? 0.42 : 0.62;
    sunLight.position.copy(sun).multiplyScalar(30); sunLight.color.set(dusk ? "#FFB27A" : "#FFF3E2"); sunLight.intensity = dusk ? 2.4 : 1.5;
    key.intensity = dusk ? 2.6 : 2.4; key.color.set(dusk ? "#CFE2FF" : "#FFFFFF");
    scene.environmentIntensity = dusk ? 1.5 : 1.15;
    for (const m of bodies) m.emissiveIntensity = dusk ? 0.22 : 0;
    moteMat.color.set(dusk ? "#E6FFF7" : "#2BB596"); moteMat.opacity = dusk ? 0.55 : 0.35; moteMat.blending = dusk ? AdditiveBlending : NormalBlending;
    moteMat.needsUpdate = true;
    frames = 0; slow = 0;
    envScene.add(sky);
    envRT?.dispose();
    envRT = pmrem.fromScene(envScene, 0.02);
    scene.environment = envRT.texture;
    scene.add(sky);
  };

  // Layout: the dome sits right of the copy on wide screens, centred low on phones.
  let W = 0, H = 0, ppu = 100, minLX = 0;
  const layout = () => {
    W = canvas.clientWidth; H = canvas.clientHeight;
    frames = 0; slow = 0; // a resize stalls a few frames; don't count them against the device
    const wasMobile = mobile;
    mobile = W < 700;
    renderer.setSize(W, H, false);
    const ax = mobile ? 0.5 : 0.735;
    ppu = mobile ? Math.min(W * 0.125, 60) : Math.min(W * 0.075, 112);
    const baseY = mobile ? H - 150 : H * 0.64;
    const ay = (baseY - 1.0 * ppu) / H;
    const fullW = 2 * Math.max(ax, 1 - ax) * W, fullH = 2 * Math.max(ay, 1 - ay) * H;
    const d = CAM.distanceTo(TARGET);
    camera.fov = (2 * Math.atan(fullH / 2 / (ppu * d)) * 180) / Math.PI;
    camera.aspect = fullW / fullH;
    camera.setViewOffset(fullW, fullH, fullW / 2 - ax * W, fullH / 2 - ay * H, W, H);
    camera.updateProjectionMatrix();
    minLX = mobile ? 8 : W * 0.55;
    if (wasMobile !== mobile || !agents.length) buildAgents();
  };

  const tension = (a: Agent) => a.pos.distanceTo(a.anchor) / (a.seg * N);
  const bandOf = (t: number): Band => (t >= LIMITS.snapped ? "snapped" : t >= LIMITS.strained ? "strained" : t >= LIMITS.taut ? "taut" : "slack");

  const mouse = { x: -999, y: -999, inside: false };
  let drag: Agent | null = null;
  const dragTarget = new Vector3();
  const tmp = new Vector3(), tmp2 = new Vector3();

  const snap = (a: Agent) => {
    a.state = "snapped"; a.t = 0;
    const pos = sparkGeo.attributes.position as BufferAttribute;
    for (let i = 0; i < SPARKS; i++) {
      pos.setXYZ(i, a.pos.x, a.pos.y, a.pos.z);
      sparkVel[i].set(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).normalize().multiplyScalar(0.02 + Math.random() * 0.05);
    }
    pos.needsUpdate = true; sparkT = 0;
    if (drag === a) { drag = null; host.style.cursor = ""; }
  };

  function step(dt: number, t: number) {
    const k = dt / 16;
    yaw += ((mouse.inside && !drag ? ((mouse.x - W * 0.735) / W) * 0.45 : 0) - yaw) * 0.03 * k;
    for (const a of agents) {
      place(a, t);
      if (drag === a) {
        a.pos.lerp(dragTarget, 0.45); a.vel.set(0, 0, 0);
      } else {
        const stiff = a.state === "snapped" ? 0.012 : 0.06;
        tmp.subVectors(a.home, a.pos).multiplyScalar(stiff * k);
        a.vel.add(tmp).multiplyScalar(0.84);
        a.pos.addScaledVector(a.vel, k);
        if (a.state === "tied") a.seg += ((a.anchor.distanceTo(a.home) * 1.012) / N - a.seg) * 0.2;
      }
      if (a.state === "tied" && drag === a && tension(a) >= LIMITS.snapped) snap(a);
      // verlet rope with gravity; it floats on the water and slides over the dome
      const g = (a.state === "snapped" ? 0.0016 : 0.00022) * k * k;
      for (let i = 1; i <= N; i++) {
        const p = a.p[i], q = a.o[i];
        tmp.subVectors(p, q).multiplyScalar(0.9);
        q.copy(p); p.add(tmp); p.y -= g;
      }
      const len = a.state === "retie" ? Math.max(0.002, a.seg * Math.min(1, a.t / 900)) : a.seg;
      for (let it = 0; it < 18; it++) {
        a.p[0].copy(a.anchor);
        for (let i = 0; i < N; i++) {
          const p = a.p[i], q = a.p[i + 1];
          tmp.subVectors(q, p);
          const dd = tmp.length() || 1e-6, f = (dd - len) / dd;
          if (i === 0) q.addScaledVector(tmp, -f);
          else { p.addScaledVector(tmp, f * 0.5); q.addScaledVector(tmp, -f * 0.5); }
        }
        if (a.state !== "snapped") {
          const f = a.state === "tied" ? 1 : Math.min(1, a.t / 900);
          tmp2.copy(a.pos).sub(a.anchor).normalize().multiplyScalar(-a.size);
          a.p[N].lerpVectors(a.anchor, tmp.copy(a.pos).add(tmp2), f);
        }
        for (let i = 1; i <= N; i++) {
          const p = a.p[i];
          if (p.y < ROPE_R) p.y = ROPE_R;
          const r = p.length();
          if (r < R + ROPE_R) p.multiplyScalar((R + ROPE_R) / r);
        }
      }
      a.t += dt;
      if (a.state === "snapped" && a.t > 1500) {
        a.state = "retie"; a.t = 0;
        for (let i = 0; i <= N; i++) { a.p[i].copy(a.anchor); a.o[i].copy(a.anchor); }
      } else if (a.state === "retie" && a.t > 1100) { a.state = "tied"; a.label = 1600; }
      a.label = Math.max(0, a.label - dt);
    }
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      p.k -= dt / 1500;
      if (p.a.state !== "tied" || p.k <= 0) {
        scene.remove(p.s, p.b);
        pulses.splice(i, 1);
        if (p.k <= 0 && p.a.state === "tied") { domeFlash = 1; addRing(0, 0, R * 1.02, R * 1.7, 1800, "#9BF3DD"); if (!p.a.hidden) p.a.label = Math.max(p.a.label, 1800); }
      }
    }
    domeFlash = Math.max(0, domeFlash - dt / 900);
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i]; r.t += dt;
      const f = r.t / r.life;
      r.m.scale.setScalar(r.from + (r.to - r.from) * (1 - Math.pow(1 - f, 2)));
      (r.m.material as MeshBasicMaterial).opacity = 0.65 * (1 - f);
      if (f >= 1) { scene.remove(r.m); (r.m.material as MeshBasicMaterial).dispose(); rings.splice(i, 1); }
    }
    if (sparkT < 900) {
      sparkT += dt;
      const pos = sparkGeo.attributes.position as BufferAttribute;
      for (let i = 0; i < SPARKS; i++) {
        sparkVel[i].y -= 0.0012 * k; sparkVel[i].multiplyScalar(0.97);
        pos.setXYZ(i, pos.getX(i) + sparkVel[i].x * k, Math.max(0.02, pos.getY(i) + sparkVel[i].y * k), pos.getZ(i) + sparkVel[i].z * k);
      }
      pos.needsUpdate = true;
    }
    sparkMat.opacity = sparkT < 900 ? 1 - sparkT / 900 : 0;
  }

  // Rope tube: rebuilt in place each frame with parallel transport frames, so it never twists.
  const T = new Vector3(), Nn = new Vector3(), B = new Vector3(), V = new Vector3();
  const writeRope = (a: Agent) => {
    const pos = a.geo.attributes.position as BufferAttribute, nor = a.geo.attributes.normal as BufferAttribute, uv = a.geo.attributes.uv as BufferAttribute;
    let len = 0;
    Nn.set(0, 1, 0);
    for (let i = 0; i <= N; i++) {
      const p = a.p[i];
      T.subVectors(a.p[Math.min(N, i + 1)], a.p[Math.max(0, i - 1)]).normalize();
      if (i === 0) { Nn.set(0, 1, 0); if (Math.abs(T.dot(Nn)) > 0.9) Nn.set(1, 0, 0); }
      Nn.addScaledVector(T, -Nn.dot(T)).normalize();
      B.crossVectors(T, Nn);
      if (i > 0) len += p.distanceTo(a.p[i - 1]);
      for (let j = 0; j <= RAD; j++) {
        const ang = (j / RAD) * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang);
        V.set(Nn.x * c + B.x * s, Nn.y * c + B.y * s, Nn.z * c + B.z * s);
        const vi = i * (RAD + 1) + j;
        pos.setXYZ(vi, p.x + V.x * ROPE_R, p.y + V.y * ROPE_R, p.z + V.z * ROPE_R);
        nor.setXYZ(vi, V.x, V.y, V.z);
        uv.setXY(vi, j / RAD, len * 9);
      }
    }
    pos.needsUpdate = true; nor.needsUpdate = true; uv.needsUpdate = true;
  };

  const white = new Color("#ffffff"), tint = new Color(), UP = new Vector3(0, 1, 0);
  const proj = new Vector3();
  const toScreen = (v: Vector3) => { proj.copy(v).project(camera); return { x: (proj.x * 0.5 + 0.5) * W, y: (-proj.y * 0.5 + 0.5) * H }; };
  const domeTop = new Vector3(0, R, 0), domeEdge = new Vector3(R, 0, 0), origin = new Vector3();

  const sync = (t: number) => {
    const ds = toScreen(origin), dt_ = toScreen(domeTop), de = toScreen(domeEdge);
    const domeR = de.x - ds.x;
    for (const a of agents) {
      a.group.position.copy(a.pos);
      a.group.rotation.y = t / 4000 + a.ph;
      const sc = 1 + a.hover * 0.25;
      a.group.scale.setScalar(sc);
      // eyelet on the side facing the dome, cleat on the dome facing the agent
      tmp.copy(a.anchor).sub(a.pos).normalize();
      a.eye.position.copy(tmp).multiplyScalar(a.size * 1.02);
      a.eye.position.applyAxisAngle(UP, -a.group.rotation.y);
      a.eye.lookAt(a.anchor);
      a.cleat.position.copy(a.anchor);
      a.cleat.lookAt(tmp2.copy(a.anchor).multiplyScalar(2));
      a.cleat.visible = a.state !== "retie" || a.t > 100;
      writeRope(a);
      let b: Band = "slack";
      if (a.state === "snapped") b = "snapped";
      else if (drag === a) b = bandOf(tension(a));
      tint.set(BAND_HEX[b]);
      a.mat.color.copy(white).lerp(tint, b === "slack" ? 0.28 + a.hover * 0.3 : 0.75);
      a.mat.opacity = a.state === "snapped" ? Math.max(0, 1 - a.t / 1500) : 1;
      const s = toScreen(a.pos);
      tmp.copy(a.pos).addScaledVector(camera.up, a.size * sc);
      const s2 = toScreen(tmp);
      a.sx = s.x; a.sy = s.y; a.sr = Math.abs(s.y - s2.y);
      a.hidden = a.z < -0.2 && drag !== a && Math.abs(s.x - ds.x) < domeR * 0.98 && s.y > dt_.y && s.y < ds.y;
      const near = !a.hidden && Math.hypot(mouse.x - s.x, mouse.y - s.y) < a.sr + 18;
      a.hover += ((near || drag === a ? 1 : 0) - a.hover) * 0.18;
    }
    for (const p of pulses) {
      const f = p.k * N, i = Math.min(N - 1, Math.floor(f)), r = f - i;
      p.b.position.lerpVectors(p.a.p[i], p.a.p[i + 1], r);
      p.s.position.copy(p.b.position);
      p.s.scale.setScalar(0.32 + Math.sin(t / 90) * 0.03);
    }
    domeMat.emissiveIntensity = (dusk ? 0.16 : 0.04) + domeFlash * 0.5;
    inlayMat.opacity = 0.55 + domeFlash * 0.45;
    const mpos = moteGeo.attributes.position as BufferAttribute;
    for (let i = 0; i < MOTES; i++) {
      let y = mpos.getY(i) + 0.0009;
      if (y > 4.6) y = 0.3;
      mpos.setY(i, y);
      mpos.setX(i, mpos.getX(i) + Math.sin(t / 3000 + i) * 0.0008);
    }
    mpos.needsUpdate = true;
    (water.material.uniforms.time as { value: number }).value = t / 1000 * 0.55;
    camera.position.set(CAM.x + (mouse.inside ? ((mouse.x / W) - 0.5) * 0.35 : 0), CAM.y, CAM.z);
    camera.lookAt(TARGET);
  };

  const labelsFor = () => {
    const order = [...agents].sort((p, q) => p.z - q.z);
    for (const a of order) {
      const top = a.sy - a.sr - 10;
      let pill = "", accent = BAND_HEX.slack, show = 0;
      if (drag === a) { const tn = tension(a), b = bandOf(tn); pill = `${a.name} · ${o.bandLabels[b]} · ${Math.min(tn, 9.99).toFixed(2)}`; accent = BAND_HEX[b]; show = 1; }
      else if (a.state === "retie" || (a.state === "snapped" && a.t < 1500)) { pill = `${a.name} · ${o.bandLabels.snapped}`; accent = BAND_HEX.snapped; show = 1; }
      else if (!a.hidden && (a.label > 0 || a.hover > 0.5) && (mobile || a.sx > minLX + 60 || a.hover > 0.5)) { pill = `${a.name} · ${o.proofLabel}`; show = Math.min(1, Math.max(a.hover, a.label / 400)); }
      if (pill && pill !== a.pillText) { a.pillEl.innerHTML = ""; const i = document.createElement("i"); i.style.background = accent; a.pillEl.append(i, document.createTextNode(pill)); a.pillText = pill; }
      else if (pill) (a.pillEl.firstChild as HTMLElement).style.background = accent;
      const pw = a.pillEl.offsetWidth || 120;
      const px = Math.min(Math.max(8 + pw / 2, a.sx), W - 8 - pw / 2);
      a.pillEl.style.transform = `translate3d(${px.toFixed(1)}px,${top.toFixed(1)}px,0) translate(-50%,-100%)`;
      a.pillEl.style.opacity = show.toFixed(2);
      const front = (ORBIT_Z - a.z) / (2 * ORBIT_Z);
      const nameOk = !mobile && !show && !a.hidden && front < 0.75 && a.sx > minLX + 40 && a.sx < W - 40;
      a.nameEl.style.transform = `translate3d(${a.sx.toFixed(1)}px,${(top + 2).toFixed(1)}px,0) translate(-50%,-100%)`;
      a.nameEl.style.opacity = nameOk ? (0.45 + 0.4 * (1 - front)).toFixed(2) : "0";
    }
  };

  const render = (t: number) => { sync(t); renderer.render(scene, camera); labelsFor(); };

  // Input
  const ray = new Raycaster(), ndc = new Vector2(), plane = new Plane(), waterPlane = new Plane(new Vector3(0, 1, 0), 0);
  const pos = (e: { clientX: number; clientY: number }) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const hit = (p: { x: number; y: number }) => {
    let best: Agent | undefined, bd = Infinity;
    for (const a of agents) {
      if (a.state !== "tied" || a.hidden) continue;
      const d = Math.hypot(p.x - a.sx, p.y - a.sy);
      if (d < a.sr + (mobile ? 24 : 16) && d < bd) { best = a; bd = d; }
    }
    return best;
  };
  const rayAt = (p: { x: number; y: number }) => { ndc.set((p.x / W) * 2 - 1, -(p.y / H) * 2 + 1); ray.setFromCamera(ndc, camera); };
  const onMove = (e: PointerEvent) => {
    const p = pos(e); mouse.x = p.x; mouse.y = p.y; mouse.inside = true;
    if (drag) {
      rayAt(p);
      if (ray.ray.intersectPlane(plane, dragTarget)) {
        dragTarget.y = Math.min(4.2, Math.max(0.3, dragTarget.y));
        const r = dragTarget.length(), min = R + drag.size * 1.2;
        if (r < min) dragTarget.multiplyScalar(min / r);
      }
    } else host.style.cursor = hit(p) ? "grab" : "";
  };
  const onLeave = () => { mouse.inside = false; mouse.x = -999; mouse.y = -999; };
  const onDown = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("a,button,input")) return;
    const p = pos(e);
    const a = hit(p);
    if (a) {
      drag = a; host.style.cursor = "grabbing";
      camera.getWorldDirection(tmp); tmp.y = 0; tmp.normalize();
      plane.setFromNormalAndCoplanarPoint(tmp, a.pos);
      dragTarget.copy(a.pos);
      host.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    } else {
      rayAt(p);
      if (ray.ray.intersectPlane(waterPlane, tmp) && tmp.length() > R) addRing(tmp.x, tmp.z, 0.05, 1.4, 2400, dusk ? "#7DE8CF" : "#2BB596");
    }
  };
  const onUp = () => { if (drag) { drag = null; host.style.cursor = ""; } };
  const onTouch = (e: TouchEvent) => { const tt = e.touches[0]; if (tt && hit(pos(tt))) e.preventDefault(); };
  host.addEventListener("pointermove", onMove);
  host.addEventListener("pointerleave", onLeave);
  host.addEventListener("pointerdown", onDown);
  addEventListener("pointerup", onUp);
  addEventListener("pointercancel", onUp);
  host.addEventListener("touchstart", onTouch, { passive: false });

  applyTheme();
  layout();

  // Loop with a frame budget: drop the pixel ratio once, then hand back to the 2D hero if the device can't keep up.
  let raf = 0, last = performance.now(), clock = 0, visible = true, nextPulse = 1200, alive = true;
  const frame = (now: number) => {
    const dt = Math.min(40, now - last); last = now;
    const raw = now - prev; prev = now;
    frames++; if (raw > (stage === 0 ? 45 : 62)) slow++;
    if (frames === 45) {
      if (slow > 22) {
        if (stage === 0 && dpr > 1) { dpr = 1; renderer.setPixelRatio(1); layout(); stage = 1; }
        else if (++strikes >= 2) { alive = false; o.onFail(); return; }
      } else { stage = Math.max(stage, 1); strikes = 0; }
      frames = 0; slow = 0;
    }
    clock += dt;
    nextPulse -= dt;
    if (nextPulse <= 0) {
      const tied = agents.filter((a) => a.state === "tied" && a !== drag && !a.hidden);
      if (tied.length) {
        const a = tied[Math.floor(Math.random() * tied.length)];
        const s = new Sprite(glowMat), b = new Mesh(beadGeo, beadMat);
        scene.add(s, b); pulses.push({ a, k: 1, s, b });
      }
      nextPulse = 1200 + Math.random() * 1000;
    }
    step(dt, clock);
    render(clock);
    if (visible && alive) raf = requestAnimationFrame(frame);
  };
  const start = () => { if (o.reduced || !alive) return; cancelAnimationFrame(raf); last = performance.now(); prev = last; frames = 0; slow = 0; raf = requestAnimationFrame(frame); };

  let disposed = false;
  void (async () => {
    try { await renderer.compileAsync(scene, camera); } catch { /* compile on first render instead */ }
    if (disposed) return;
    render(0);
    o.onReady();
    start();
  })();

  const io = new IntersectionObserver(([en]) => {
    const v = en.isIntersecting && !document.hidden;
    if (v && !visible) { visible = true; start(); } else if (!v) { visible = false; cancelAnimationFrame(raf); }
  });
  io.observe(canvas);
  const onVis = () => { if (document.hidden) { visible = false; cancelAnimationFrame(raf); } else { visible = true; start(); } };
  document.addEventListener("visibilitychange", onVis);
  const onResize = () => { layout(); if (o.reduced) render(clock); };
  addEventListener("resize", onResize);
  const mo = new MutationObserver(() => { applyTheme(); if (o.reduced) render(clock); });
  mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });

  return () => {
    disposed = true; alive = false;
    cancelAnimationFrame(raf); io.disconnect(); mo.disconnect();
    document.removeEventListener("visibilitychange", onVis);
    removeEventListener("resize", onResize);
    host.removeEventListener("pointermove", onMove);
    host.removeEventListener("pointerleave", onLeave);
    host.removeEventListener("pointerdown", onDown);
    removeEventListener("pointerup", onUp);
    removeEventListener("pointercancel", onUp);
    host.removeEventListener("touchstart", onTouch);
    labels.replaceChildren();
    scene.traverse((ob) => {
      const m = ob as Mesh;
      m.geometry?.dispose();
      const mat = m.material as { dispose?: () => void } | { dispose?: () => void }[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose?.()); else mat?.dispose?.();
    });
    envRT?.dispose(); pmrem.dispose(); ropeTex.dispose(); dot.dispose(); shade.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  };
}
