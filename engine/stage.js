// Rise & Remember 3D stage: deterministic, time-driven low-poly "toy diorama" renderer.
// window.initStage(timeline, videoId) then window.renderAt(seconds) draws exactly that frame.
import * as THREE from 'three';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => { t = clamp(t); return t * t * (3 - 2 * t); };
const easeOut = t => 1 - Math.pow(1 - clamp(t), 3);
const backOut = t => { t = clamp(t); const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const pick = (r, a) => a[Math.floor(r() * a.length) % a.length];

let birds, stars, sunGlow, TL, VID, W, H, PORTRAIT, renderer, scene, camera, sun, hemi, sky, sunDisc, fillLight;
const COLORS = { red: 0xb3202f, blue: 0x2f5fa8, green: 0x3f8f4f, gold: 0xe0b030, purple: 0x7a4aa8, white: 0xe8e4d8, black: 0x2a2a30, orange: 0xd9772b, brown: 0x7a5232, grey: 0x7c8088, teal: 0x2a8f94, pink: 0xd9708f, yellow: 0xe8cf4a, crimson: 0x8f1a2a, navy: 0x1f3a6e };
const SKINS = { pale: 0xf6d5bc, tan: 0xe3ad7e, brown: 0xa5714c, dark: 0x6b4630 };
const colorOf = (v, d = 0x888888) => { if (typeof v === 'number') return v; if (!v) return d; const s = String(v).toLowerCase(); if (COLORS[s] !== undefined) return COLORS[s]; if (/^#?[0-9a-f]{6}$/.test(s)) return parseInt(s.replace('#', ''), 16); return d; };

// ----------------------------------------------------------------- materials & primitives
const matCache = new Map();
function mat(color, o = {}) {
  const k = color + '|' + (o.rough ?? .85) + '|' + (o.emissive ?? 0) + '|' + (o.vc ? 1 : 0) + '|' + (o.metal ?? 0);
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: o.rough ?? .85, metalness: o.metal ?? 0, emissive: o.emissive ?? 0, vertexColors: !!o.vc }));
  return matCache.get(k);
}
const OUTLINE = new THREE.MeshBasicMaterial({ color: 0x0b0b12, side: THREE.BackSide });
function mesh(geo, color, o = {}) {
  const m = new THREE.Mesh(geo, o.material || mat(color, o));
  m.castShadow = o.cast !== false; m.receiveShadow = o.receive !== false;
  if (o.pos) m.position.set(...o.pos); if (o.rot) m.rotation.set(...o.rot); if (o.scale) m.scale.set(...o.scale);
  if (o.parent) o.parent.add(m);
  if (o.outline) { const ol = new THREE.Mesh(m.geometry, OUTLINE); ol.scale.setScalar(o.outline); ol.userData.outline = true; m.add(ol); }
  return m;
}
const box = (w, h, d, c, o) => mesh(new THREE.BoxGeometry(w, h, d), c, o);
const cyl = (rt, rb, h, seg, c, o) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg), c, o);
const cone = (r, h, seg, c, o) => mesh(new THREE.ConeGeometry(r, h, seg), c, o);
const sph = (r, c, o, ws = 14, hs = 10) => mesh(new THREE.SphereGeometry(r, ws, hs), c, o);
const caps = (r, l, c, o) => mesh(new THREE.CapsuleGeometry(r, l, 4, 10), c, o);

// ----------------------------------------------------------------- lighting presets
const TIMES = {
  day:   { sunC: 0xfff1d6, sunI: 2.6, dir: [-8, 14, 9],  hemiS: 0xbfdcff, hemiG: 0x7a8a5a, hemiI: 1.0, top: 0x4a8fe0, hor: 0xcfe6f7, fog: 0xcfe6f7, fogD: .010, exp: 1.05, disc: 0xfff6c8 },
  dawn:  { sunC: 0xffb98a, sunI: 2.2, dir: [-12, 6, 8],  hemiS: 0xffd6c0, hemiG: 0x6a5a6a, hemiI: .9, top: 0x5d7fc0, hor: 0xffc9a0, fog: 0xf0c4a8, fogD: .013, exp: 1.05, disc: 0xffe0a8 },
  dusk:  { sunC: 0xff8a4a, sunI: 2.3, dir: [10, 5, 8],   hemiS: 0xe0a080, hemiG: 0x4a3a4a, hemiI: .8, top: 0x2f3f7a, hor: 0xff9a60, fog: 0xd88a68, fogD: .014, exp: 1.05, disc: 0xffc070 },
  night: { sunC: 0x8aa8ff, sunI: 1.2, dir: [-8, 12, 6],  hemiS: 0x3a4a8a, hemiG: 0x1a1a2a, hemiI: .8, top: 0x050818, hor: 0x1b2448, fog: 0x141a38, fogD: .016, exp: 1.15, disc: 0xe8ecff },
  storm: { sunC: 0xb8c4d8, sunI: 1.3, dir: [-6, 12, 6],  hemiS: 0x8a98ac, hemiG: 0x3a3e44, hemiI: .9, top: 0x40485a, hor: 0x78808e, fog: 0x6c7482, fogD: .02, exp: 1.0, disc: 0x000000 },
  indoor:{ sunC: 0xffe2b0, sunI: 1.1, dir: [-3, 9, 7],   hemiS: 0x9a8a78, hemiG: 0x3a2e28, hemiI: .8, top: 0x20181a, hor: 0x30221e, fog: 0x2a1e1a, fogD: .006, exp: 1.2, disc: 0x000000 },
};
function setTime(name) {
  const T = TIMES[name] || TIMES.day;
  sun.color.setHex(T.sunC); sun.intensity = T.sunI; sun.position.set(...T.dir).multiplyScalar(1.0);
  hemi.color.setHex(T.hemiS); hemi.groundColor.setHex(T.hemiG); hemi.intensity = T.hemiI;
  sky.material.uniforms.top.value.setHex(T.top); sky.material.uniforms.hor.value.setHex(T.hor);
  scene.fog.color.setHex(T.fog); scene.fog.density = T.fogD; renderer.toneMappingExposure = T.exp;
  sunDisc.visible = T.disc !== 0; sunDisc.material.color.setHex(T.disc);
  sunDisc.position.set(...T.dir).normalize().multiplyScalar(300);
  sunGlow.visible = T.disc !== 0; sunGlow.position.copy(sunDisc.position); sunGlow.material.color.setHex(name === 'night' ? 0x9ab0ff : 0xffe2a0);
  stars.visible = name === 'night'; birds.visible = (name === 'day' || name === 'dawn' || name === 'dusk');
}

// ----------------------------------------------------------------- terrain & scatter helpers
function vnoise(x, y, seed) {
  const f = (i, j) => { let h = Math.imul(i * 374761393 + j * 668265263 + seed * 1442695041, 1274126177); h = (h ^ h >>> 13) >>> 0; return h / 4294967296; };
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return lerp(lerp(f(xi, yi), f(xi + 1, yi), u), lerp(f(xi, yi + 1), f(xi + 1, yi + 1), u), v);
}
let terrH = null;
function terrain(seed, o) {
  const size = o.size || 240, seg = o.seg || 70, g = new THREE.PlaneGeometry(size, size, seg, seg); g.rotateX(-Math.PI / 2);
  const hf = (x, z) => {
    const d = Math.hypot(x * .9, z + 2), mask = smooth((d - (o.flat ?? 9)) / (o.ramp ?? 22));
    let h = (vnoise(x / (o.scale ?? 14), z / (o.scale ?? 14), seed) * 2 - 1 + .5 * (vnoise(x / 5, z / 5, seed + 9) * 2 - 1)) * (o.amp ?? 4) * mask;
    if (o.dunes) h += Math.sin(x / 7 + Math.sin(z / 9) * 2) * 1.1 * mask;
    return h + (o.floor || 0);
  };
  const p = g.attributes.position, cols = new Float32Array(p.count * 3), c1 = new THREE.Color(o.low), c2 = new THREE.Color(o.high), tmp = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), h = hf(x, z); p.setY(i, h);
    tmp.copy(c1).lerp(c2, clamp((h / (o.amp ?? 4) + 1) / 2 + (vnoise(x * .8, z * .8, seed + 3) - .5) * .25));
    cols[i * 3] = tmp.r; cols[i * 3 + 1] = tmp.g; cols[i * 3 + 2] = tmp.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3)); g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat(0xffffff, { vc: true, rough: 1 })); m.receiveShadow = true; terrH = hf; return m;
}
function addGrass(group, r, n, flowers = true) {
  if (!terrH) return;
  const tuft = new THREE.ConeGeometry(.09, .4, 4), im = new THREE.InstancedMesh(tuft, mat(0xffffff), n), col = new THREE.Color(), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pp = new THREE.Vector3(), sc = new THREE.Vector3();
  let k = 0;
  for (let i = 0; i < n * 3 && k < n; i++) { const x = (r() - .5) * 90, z = -r() * 60 + 8; if (Math.abs(x) < 3.2 && z > -4 && z < 7) continue;
    const s = .5 + r() * .7; pp.set(x, terrH(x, z) + .16 * s, z); e.set((r() - .5) * .3, r() * 6, (r() - .5) * .3); q.setFromEuler(e); sc.set(s, s * (.8 + r() * .8), s); m4.compose(pp, q, sc); im.setMatrixAt(k, m4);
    col.setHSL(.24 + r() * .08, .55, .30 + r() * .16); im.setColorAt(k, col); k++; }
  im.count = k; im.castShadow = false; group.add(im);
  if (flowers) { const fg = new THREE.SphereGeometry(.12, 6, 5), fm = new THREE.InstancedMesh(fg, mat(0xffffff), 90); let j = 0;
    for (let i = 0; i < 400 && j < 90; i++) { const x = (r() - .5) * 70, z = -r() * 45 + 6; if (Math.abs(x) < 3.5 && z > -4 && z < 7) continue; pp.set(x, terrH(x, z) + .45, z); q.identity(); sc.set(1, 1, 1); m4.compose(pp, q, sc); fm.setMatrixAt(j, m4); col.setHex(pick(r, [0xffe14a, 0xff6a8a, 0xffffff, 0xb48cff, 0xff9a3a])); fm.setColorAt(j, col); j++; }
    fm.count = j; group.add(fm); }
}
const groundAt = (t, x, z) => 0; // characters stand on the flat center area
function scatter(group, r, n, minR, maxR, make, seed) {
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2, d = lerp(minR, maxR, Math.sqrt(r()));
    const x = Math.cos(a) * d * 1.25, z = Math.sin(a) * d - 6; if (Math.abs(x) < 7 && z > -9) continue;
    const o = make(r, x, z); if (o) { o.position.set(x, o.position.y + (terrH ? terrH(x, z) : 0), z); group.add(o); }
  }
}
function tree(r, kind = 'pine') {
  const g = new THREE.Group(), s = .8 + r() * 1.1;
  cyl(.18 * s, .24 * s, 1.2 * s, 6, 0x6b4a2e, { parent: g, pos: [0, .6 * s, 0] });
  if (kind === 'round') { sph(1.1 * s, pick(r, [0x4f9a4a, 0x5aa850, 0x3f8a44]), { parent: g, pos: [0, 2 * s, 0] }, 7, 6); }
  else for (let i = 0; i < 3; i++) cone((1.35 - i * .3) * s, 1.5 * s, 7, pick(r, [0x2f7a45, 0x3a8a4a, 0x2a6a40]), { parent: g, pos: [0, (1.5 + i * .85) * s, 0] });
  g.position.y = 0; return g;
}
function rock(r) { const s = .5 + r() * 1.4, m = mesh(new THREE.DodecahedronGeometry(s, 0), 0x8a8c92, { pos: [0, s * .4, 0], rot: [r() * 3, r() * 3, 0], scale: [1, .7, 1] }); return m; }
function clouds(group, r, n, y) {
  const g = new THREE.Group(); g.userData.drift = true;
  for (let i = 0; i < n; i++) {
    const c = new THREE.Group(); c.position.set((r() - .5) * 260, y + r() * 20, -60 - r() * 120);
    for (let k = 0; k < 4; k++) sph(4 + r() * 4, 0xffffff, { parent: c, pos: [k * 5 - 7, r() * 2, r() * 3], scale: [1.4, .8, 1], cast: false, receive: false, material: new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, transparent: true, opacity: .92 }) });
    g.add(c);
  }
  group.add(g); return g;
}

// ----------------------------------------------------------------- settings (environments)
const SETTINGS = {};
const DEFAULT_TIME = { plains: 'day', desert: 'day', sea: 'day', castle: 'dusk', forest: 'day', mountains: 'dawn', city: 'day', battlefield: 'dusk', throne: 'indoor', map: 'indoor', camp: 'night', snow: 'day', village: 'day', temple: 'dawn' };

function tent(c, s = 1) { const g = new THREE.Group(); cone(1.6 * s, 2.2 * s, 4, c, { parent: g, pos: [0, 1.1 * s, 0], rot: [0, Math.PI / 4, 0] }); box(.5 * s, .9 * s, .05, 0x2a1a10, { parent: g, pos: [0, .45 * s, 1.1 * s] }); return g; }
function banner(c, h = 4) { const g = new THREE.Group(); cyl(.06, .06, h, 6, 0x5a3a22, { parent: g, pos: [0, h / 2, 0] }); const cloth = box(1.5, .9, .04, c, { parent: g, pos: [.8, h - .6, 0] }); g.userData.cloth = cloth; sph(.1, 0xe0b030, { parent: g, pos: [0, h + .05, 0] }); return g; }
function house(r, wall, roof) { const g = new THREE.Group(), w = 2.4 + r(), d = 2.2 + r(); box(w, 1.8, d, wall, { parent: g, pos: [0, .9, 0] }); cone(Math.max(w, d) * .78, 1.3, 4, roof, { parent: g, pos: [0, 2.4, 0], rot: [0, Math.PI / 4, 0] }); box(.5, .9, .06, 0x4a2e1a, { parent: g, pos: [0, .45, d / 2 + .02] }); return g; }
function column(h = 5, c = 0xe9e2d2) { const g = new THREE.Group(); cyl(.5, .55, .3, 10, c, { parent: g, pos: [0, .15, 0] }); cyl(.38, .42, h, 10, c, { parent: g, pos: [0, h / 2 + .3, 0] }); box(1.1, .3, 1.1, c, { parent: g, pos: [0, h + .45, 0] }); return g; }
function palm(r) { const g = new THREE.Group(), h = 3.5 + r() * 2; cyl(.14, .2, h, 6, 0x8a6a40, { parent: g, pos: [0, h / 2, 0], rot: [0, 0, (r() - .5) * .2] }); for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; box(.2, .05, 1.8, 0x3f8f3f, { parent: g, pos: [Math.cos(a) * .8, h - .1, Math.sin(a) * .8], rot: [0, -a + Math.PI / 2, .4] }); } return g; }
function fireAt(group, x, z) { const g = new THREE.Group(); g.position.set(x, 0, z); for (let i = 0; i < 5; i++) cyl(.08, .08, 1, 5, 0x5a3a22, { parent: g, pos: [Math.cos(i) * .25, .15, Math.sin(i) * .25], rot: [Math.PI / 2.4, i * 1.2, 0] }); const flame = cone(.35, 1, 6, 0xffa030, { parent: g, pos: [0, .7, 0], emissive: 0xff5a10, cast: false }); const light = new THREE.PointLight(0xff8a40, 25, 16, 1.6); light.position.set(0, 1.2, 0); g.add(light); g.userData.flame = flame; g.userData.light = light; group.add(g); return g; }

SETTINGS.plains = (r, o = {}) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: o.low || 0x4c8f3e, high: o.high || 0x8fbf55, amp: 4.5 }));
  scatter(g, r, 70, 14, 100, (r, x, z) => r() < .85 ? tree(r, r() < .5 ? 'round' : 'pine') : rock(r)); addGrass(g, r, 700); clouds(g, r, 6, 55); return { group: g, fx: 'dust' };
};
SETTINGS.forest = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0x2f6a3a, high: 0x4a8a44, amp: 3 }));
  scatter(g, r, 170, 9, 90, (r) => tree(r, r() < .25 ? 'round' : 'pine')); scatter(g, r, 14, 12, 60, rock); return { group: g, fog: 1.7 };
};
SETTINGS.desert = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0xd9a95a, high: 0xf0cf86, amp: 3, dunes: true, scale: 18 }));
  for (let i = 0; i < 3; i++) { const p = cone(14 + r() * 8, 14 + r() * 6, 4, 0xe3c37a, { pos: [-60 + i * 42 + r() * 10, 6, -80 - r() * 30], rot: [0, Math.PI / 4, 0] }); g.add(p); }
  scatter(g, r, 14, 14, 70, (r) => palm(r)); scatter(g, r, 10, 12, 70, rock); return { group: g, fx: 'dust' };
};
SETTINGS.snow = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0xdfe8f2, high: 0xffffff, amp: 3.5 }));
  scatter(g, r, 90, 12, 90, (r) => { const t = tree(r, 'pine'); t.children.forEach(c => { if (c.geometry && c.geometry.type === 'ConeGeometry') c.material = mat(0xf4f8ff); }); return t; });
  return { group: g, fx: 'snow', time: 'day' };
};
SETTINGS.mountains = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0x6a7a5a, high: 0xb8bcc0, amp: 5 }));
  for (let i = 0; i < 9; i++) { const h = 30 + r() * 30, x = -110 + i * 28 + r() * 10, z = -95 - r() * 40; cone(16 + r() * 8, h, 6, 0x7a7e86, { parent: g, pos: [x, h / 2 - 2, z] }); cone(8, h * .32, 6, 0xffffff, { parent: g, pos: [x, h * .84 - 2, z] }); }
  scatter(g, r, 40, 12, 70, (r) => tree(r, 'pine')); clouds(g, r, 4, 50); return { group: g };
};
SETTINGS.village = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0x5a9a45, high: 0x9ac85a, amp: 2.5 }));
  for (let i = 0; i < 9; i++) { const h = house(r, pick(r, [0xe8d8b8, 0xd8c8a0, 0xcdb890]), pick(r, [0x9a4a2a, 0x7a5a3a, 0xa8583a])); h.position.set(-26 + i * 6.5 + r() * 2, 0, -14 - r() * 18); h.rotation.y = (r() - .5) * .6; g.add(h); }
  scatter(g, r, 30, 18, 80, (r) => tree(r, 'round')); addGrass(g, r, 500); clouds(g, r, 5, 55); return { group: g, fx: 'dust' };
};
SETTINGS.city = (r) => {
  const g = new THREE.Group(), f = box(80, .4, 60, 0xcab898, { pos: [0, -.2, -6], cast: false }); g.add(f);
  for (let i = 0; i < 14; i++) { const w = 5 + r() * 5, h = 5 + r() * 9, b = box(w, h, 5 + r() * 4, pick(r, [0xe0cfa8, 0xd4bf94, 0xe8dcc0]), { pos: [-38 + i * 5.8 + r() * 2, h / 2, -26 - r() * 10] }); g.add(b); if (r() < .6) g.add(box(w + .6, .5, 6, pick(r, [0xa8503a, 0xb86a3a]), { pos: [b.position.x, h + .25, b.position.z] })); }
  for (let i = 0; i < 5; i++) { const s = new THREE.Group(); box(2.6, .15, 1.8, 0x6a4a2e, { parent: s, pos: [0, 1.2, 0] }); box(3, .12, 2.2, pick(r, [0xc03a3a, 0x3a6ac0, 0xe0b030]), { parent: s, pos: [0, 2.3, 0] }); [-1.2, 1.2].forEach(x => cyl(.06, .06, 2.3, 5, 0x5a3a22, { parent: s, pos: [x, 1.15, .8] })); s.position.set(-16 + i * 8, 0, -10 - r() * 3); g.add(s); }
  for (let i = 0; i < 6; i++) { const c = column(6); c.position.set(-20 + i * 8, 0, -17); g.add(c); }
  clouds(g, r, 4, 55); return { group: g };
};
SETTINGS.temple = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0x8a9a6a, high: 0xb8c488, amp: 3, flat: 16 }));
  for (let i = 0; i < 4; i++) box(24 - i * 1.4, .5, 14 - i * 1.0, 0xe9e2d2, { parent: g, pos: [0, .25 + i * .5, -18], cast: true });
  for (let i = 0; i < 6; i++) { const c = column(6.5); c.position.set(-10 + i * 4, 2, -21); g.add(c); }
  box(24, 1, 12, 0xe9e2d2, { parent: g, pos: [0, 10.2, -21] }); { const sh = new THREE.Shape(); sh.moveTo(-12.5, 0); sh.lineTo(12.5, 0); sh.lineTo(0, 3.4); sh.closePath(); const m = mesh(new THREE.ExtrudeGeometry(sh, { depth: 11, bevelEnabled: false }), 0xd8cfbc, { parent: g, pos: [0, 10.7, -26.5] }); }
  scatter(g, r, 30, 25, 80, (r) => r() < .6 ? tree(r, 'round') : rock(r)); addGrass(g, r, 400); clouds(g, r, 6, 55); return { group: g, fx: 'dust' };
};
SETTINGS.castle = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0x4f8a3c, high: 0x86b052, amp: 3 }));
  const stone = 0xb9b4a8, dark = 0x8d887c; box(46, 9, 3, stone, { parent: g, pos: [0, 4.5, -22] });
  for (let i = -11; i <= 11; i++) box(1.4, 1.2, 3.2, stone, { parent: g, pos: [i * 2, 9.6, -22] });
  box(7, 7, 3.4, 0x2a1a12, { parent: g, pos: [0, 3.5, -20.2] });
  [-23, 23].forEach(x => { cyl(4, 4.4, 15, 10, stone, { parent: g, pos: [x, 7.5, -22] }); cone(5, 5, 10, 0xa8383a, { parent: g, pos: [x, 17.5, -22] }); });
  box(12, 22, 10, stone, { parent: g, pos: [0, 11, -32] }); cone(8.6, 7, 4, 0xa8383a, { parent: g, pos: [0, 25.5, -32], rot: [0, Math.PI / 4, 0] });
  [-8, 8].forEach(x => { const b = banner(0xb3202f, 7); b.position.set(x, 8, -20); g.add(b); g.userData.banners = (g.userData.banners || []).concat(b); });
  scatter(g, r, 34, 24, 90, (r) => tree(r, 'round')); addGrass(g, r, 450); clouds(g, r, 5, 55); return { group: g, fx: 'dust' };
};
SETTINGS.battlefield = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0x6a7a3a, high: 0x9a9a52, amp: 3 }));
  for (let i = 0; i < 4; i++) { const t = tent(pick(r, [0xe8e0cc, 0xcc4a3a, 0x3a5aa8]), 1.2); t.position.set(-30 + i * 20 + r() * 4, 0, -18 - r() * 6); g.add(t); }
  const bs = []; for (let i = 0; i < 4; i++) { const b = banner(pick(r, [0xb3202f, 0x2f5fa8]), 6); b.position.set(-24 + i * 16, 0, -13); g.add(b); bs.push(b); } g.userData.banners = bs;
  scatter(g, r, 16, 14, 70, (r) => r() < .5 ? rock(r) : tree(r, 'pine')); clouds(g, r, 5, 50); return { group: g, fx: 'smoke', time: 'dusk' };
};
SETTINGS.camp = (r) => {
  const g = new THREE.Group(); g.add(terrain(r() * 1e4 | 0, { low: 0x233a2a, high: 0x3a5a3a, amp: 3 }));
  for (let i = 0; i < 3; i++) { const t = tent(pick(r, [0xb8a888, 0x8a7a5a]), 1.1); t.position.set(-16 + i * 16, 0, -14 - r() * 4); g.add(t); }
  scatter(g, r, 60, 16, 80, (r) => tree(r, 'pine')); const fire = fireAt(g, 0, 2.2); g.userData.fire = fire;
  const pts = new Float32Array(300 * 3); for (let i = 0; i < 300; i++) { pts[i * 3] = (r() - .5) * 380; pts[i * 3 + 1] = 40 + r() * 140; pts[i * 3 + 2] = -80 - r() * 150; }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pts, 3)); const stars = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, fog: false, sizeAttenuation: false })); g.add(stars);
  return { group: g, fx: 'embers', time: 'night' };
};
SETTINGS.throne = (r) => {
  const g = new THREE.Group();
  box(60, .4, 50, 0x6a5a4a, { parent: g, pos: [0, -.2, -12], cast: false }); box(5, .05, 40, 0x9a1f2e, { parent: g, pos: [0, .03, -14], cast: false });
  box(60, 22, .6, 0x4a3e38, { parent: g, pos: [0, 11, -28] });
  for (let i = 0; i < 6; i++) { const c = column(14, 0x8a7e72); c.position.set(i < 3 ? -12 : 12, 0, -24 + (i % 3) * 7); g.add(c); }
  box(4.4, .6, 3.2, 0x5a4a3a, { parent: g, pos: [0, .3, -24] }); box(3.4, 1.2, 2.4, 0xc99a28, { parent: g, pos: [0, 1.2, -24.2] }); box(3.2, 5.2, .6, 0xc99a28, { parent: g, pos: [0, 3.6, -25.2] }); sph(.4, 0xb3202f, { parent: g, pos: [0, 6.5, -25.2] });
  [-1, 1].forEach((s, i) => { const t = new THREE.Group(); cyl(.1, .1, 2.6, 6, 0x5a3a22, { parent: t, pos: [0, 1.3, 0] }); cone(.28, .8, 6, 0xffa030, { parent: t, pos: [0, 3, 0], emissive: 0xff5a10, cast: false }); t.position.set(s * 8, 0, -16); g.add(t); g.userData['torch' + i] = t; });
  const L = new THREE.PointLight(0xff9a50, 60, 40, 1.6); L.position.set(0, 4.5, -10); g.add(L); g.userData.light = L;
  [-6, 6].forEach(x => { const b = banner(0xb3202f, 9); b.position.set(x, 11, -27.5); g.add(b); });
  return { group: g, indoor: true, time: 'indoor' };
};
SETTINGS.sea = (r) => {
  const g = new THREE.Group(), geo = new THREE.PlaneGeometry(420, 420, 90, 90); geo.rotateX(-Math.PI / 2);
  const wm = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x2a86b8, flatShading: true, roughness: .4, metalness: .05, emissive: 0x0a2a40 })); wm.receiveShadow = true; wm.position.y = -.9; g.add(wm); g.userData.water = wm;
  box(11, .5, 7, 0x8a6238, { parent: g, pos: [0, .1, 0] }); box(11.4, .7, .3, 0x6a4a28, { parent: g, pos: [0, .7, 3.4] }); box(11.4, .7, .3, 0x6a4a28, { parent: g, pos: [0, .7, -3.4] });
  cyl(.2, .26, 17, 8, 0x5a3a22, { parent: g, pos: [0, 8.5, -3.4] }); box(.12, .12, 7, 0x5a3a22, { parent: g, pos: [0, 14, -3.4], rot: [0, Math.PI / 2, 0] });
  const sail = box(6, 5.2, .1, 0xf1ead8, { parent: g, pos: [0, 11.2, -3.1] }); g.userData.sail = sail; box(1.8, 1.8, .12, 0xb3202f, { parent: g, pos: [0, 11.6, -3.0] });
  for (let i = 0; i < 4; i++) { const s = new THREE.Group(); box(5, 1.2, 2.4, 0x6a4a28, { parent: s, pos: [0, .2, 0] }); cyl(.08, .08, 7, 6, 0x5a3a22, { parent: s, pos: [0, 4, 0] }); box(3, 4, .08, 0xf1ead8, { parent: s, pos: [0, 4.6, .1] }); s.position.set(-70 + i * 46 + r() * 16, -.4, -60 - r() * 60); g.add(s); }
  clouds(g, r, 8, 50); return { group: g, platform: .35 };
};
SETTINGS.map = (r, o = {}) => {
  const g = new THREE.Group();
  box(90, 1, 90, 0x5a3c26, { parent: g, pos: [0, -.5, -8], cast: false });
  const cv = document.createElement('canvas'); cv.width = PORTRAIT ? 1024 : 1536; cv.height = PORTRAIT ? 1536 : 1024; const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const par = new THREE.Mesh(PORTRAIT ? new THREE.PlaneGeometry(24, 36) : new THREE.PlaneGeometry(36, 24), new THREE.MeshStandardMaterial({ map: tex, roughness: .95 })); par.rotation.x = -Math.PI / 2; par.position.set(0, .03, -6); par.receiveShadow = true; g.add(par);
  for (let i = 0; i < 4; i++) { const cx = i < 2 ? -18.4 : 18.4, cz = i % 2 ? 6 : -18; cyl(.4, .4, 24.4, 10, 0xd8c8a0, { parent: g, pos: [cx, .3, -6], rot: [Math.PI / 2, 0, 0] }); break; }
  g.userData.canvas = cv; g.userData.tex = tex; g.userData.seed = r() * 1e4 | 0;
  return { group: g, map: true, time: 'indoor' };
};

// ----------------------------------------------------------------- characters
function makeHat(kind, cloth) {
  const g = new THREE.Group(); if (!kind || kind === 'none') return g;
  const gold = 0xe0b030;
  if (kind === 'crown') { cyl(.36, .4, .22, 10, gold, { parent: g, pos: [0, .02, 0], outline: 1.06 }); for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; cone(.075, .26, 5, gold, { parent: g, pos: [Math.cos(a) * .36, .26, Math.sin(a) * .36] }); } sph(.07, 0xb3202f, { parent: g, pos: [0, .02, .4] }); }
  else if (kind === 'helmet') { mesh(new THREE.SphereGeometry(.5, 14, 10, 0, Math.PI * 2, 0, Math.PI * .55), 0x9aa0aa, { parent: g, pos: [0, -.12, 0], outline: 1.05, metal: .3, rough: .5 }); box(.1, .1, .5, 0xb3202f, { parent: g, pos: [0, .38, 0] }); box(.1, .3, .5, 0xb3202f, { parent: g, pos: [0, .4, 0] }); box(.1, .3, .1, 0x9aa0aa, { parent: g, pos: [0, -.12, .5] }); }
  else if (kind === 'turban') { mesh(new THREE.TorusGeometry(.4, .17, 8, 16), 0xf1ead8, { parent: g, pos: [0, 0, 0], rot: [Math.PI / 2, 0, 0], outline: 1.05 }); sph(.34, 0xf1ead8, { parent: g, pos: [0, .1, 0], scale: [1, .8, 1] }); sph(.08, 0x2a8f94, { parent: g, pos: [0, .05, .42] }); }
  else if (kind === 'cap') { mesh(new THREE.SphereGeometry(.47, 12, 8, 0, Math.PI * 2, 0, Math.PI * .5), cloth, { parent: g, pos: [0, -.1, 0], outline: 1.05 }); box(.5, .05, .4, cloth, { parent: g, pos: [0, -.08, .45] }); }
  else if (kind === 'hood') { mesh(new THREE.SphereGeometry(.53, 12, 10, 0, Math.PI * 2, 0, Math.PI * .72), cloth, { parent: g, pos: [0, -.12, -.03], outline: 1.04 }); }
  else if (kind === 'laurel') { mesh(new THREE.TorusGeometry(.43, .045, 6, 18), 0x3f8f3f, { parent: g, rot: [Math.PI / 2, 0, 0], pos: [0, -.02, 0] }); }
  else if (kind === 'tricorn') { cyl(.55, .55, .1, 3, 0x2a2a30, { parent: g, pos: [0, 0, 0], rot: [0, .5, 0], outline: 1.05 }); cyl(.3, .34, .3, 8, 0x2a2a30, { parent: g, pos: [0, .2, 0] }); }
  else if (kind === 'feather') { mesh(new THREE.SphereGeometry(.47, 12, 8, 0, Math.PI * 2, 0, Math.PI * .5), cloth, { parent: g, pos: [0, -.1, 0], outline: 1.05 }); box(.06, .5, .2, 0xe8e0d0, { parent: g, pos: [.25, .3, 0], rot: [0, 0, -.5] }); }
  return g;
}
function makeProp(kind) {
  const g = new THREE.Group(); if (!kind || kind === 'none') return g;
  if (kind === 'sword') { box(.07, .85, .02, 0xcfd3da, { parent: g, pos: [0, .6, 0], metal: .6, rough: .3 }); box(.3, .06, .06, 0xc99a28, { parent: g, pos: [0, .17, 0] }); box(.06, .2, .06, 0x5a3a22, { parent: g, pos: [0, .05, 0] }); }
  else if (kind === 'staff') { cyl(.035, .035, 1.9, 6, 0x6a4a2e, { parent: g, pos: [0, .5, 0] }); sph(.1, 0x4ac8e8, { parent: g, pos: [0, 1.5, 0], emissive: 0x1a6a88 }); }
  else if (kind === 'scroll') { cyl(.07, .07, .45, 8, 0xf1e4c0, { parent: g, pos: [0, .1, 0], rot: [0, 0, Math.PI / 2] }); }
  else if (kind === 'torch') { cyl(.04, .04, .7, 6, 0x5a3a22, { parent: g, pos: [0, .3, 0] }); cone(.12, .35, 6, 0xffa030, { parent: g, pos: [0, .8, 0], emissive: 0xff5a10, cast: false }); }
  else if (kind === 'flag') { const b = banner(0xb3202f, 2.2); b.position.set(0, -.5, 0); g.add(b); g.userData.cloth = b.userData.cloth; }
  else if (kind === 'spear') { cyl(.03, .03, 2.4, 6, 0x6a4a2e, { parent: g, pos: [0, .7, 0] }); cone(.07, .3, 5, 0xcfd3da, { parent: g, pos: [0, 2, 0] }); }
  else if (kind === 'cannon') { cyl(.18, .24, 1, 10, 0x2a2a30, { parent: g, pos: [0, 0, .3], rot: [Math.PI / 2.2, 0, 0], metal: .5 }); cyl(.22, .22, .08, 10, 0x5a3a22, { parent: g, pos: [.28, -.1, 0], rot: [0, 0, Math.PI / 2] }); }
  return g;
}
function makeCharacter(look = {}, idx = 0) {
  const skin = SKINS[look.skin] ?? colorOf(look.skin, SKINS.tan), cloth = colorOf(look.cloth, pick(rng(idx + 7), [0x2f5fa8, 0xb3202f, 0x3f8f4f, 0x7a4aa8]));
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const legs = [-1, 1].map(s => { const l = new THREE.Group(); l.position.set(s * .17, .62, 0); cyl(.12, .11, .62, 8, 0x2a2a30, { parent: l, pos: [0, -.31, 0], outline: 1.1 }); box(.24, .12, .36, 0x3a2a20, { parent: l, pos: [0, -.62, .06] }); body.add(l); return l; });
  const torso = new THREE.Group(); torso.position.set(0, .62, 0); body.add(torso);
  caps(.34, .46, cloth, { parent: torso, pos: [0, .5, 0], outline: 1.06 }); box(.72, .1, .5, 0x5a3a22, { parent: torso, pos: [0, .27, 0] });
  const arms = [-1, 1].map(s => { const a = new THREE.Group(); a.position.set(s * .43, .92, 0); caps(.1, .42, cloth, { parent: a, pos: [0, -.3, 0], outline: 1.12 }); const hand = sph(.12, skin, { parent: a, pos: [0, -.62, 0], outline: 1.12 }); a.userData.hand = hand; torso.add(a); return a; });
  const head = new THREE.Group(); head.position.set(0, 1.62, 0); torso.add(head);
  sph(.44, skin, { parent: head, outline: 1.05 }, 16, 12); sph(.07, skin, { parent: head, pos: [0, -.02, .43], scale: [1, 1, .8] });
  [-1, 1].forEach(sd => sph(.09, skin, { parent: head, pos: [sd * .43, -.02, -.02], scale: [.6, 1, .8], cast: false }, 8, 6));
  [-1, 1].forEach(sd => sph(.075, 0xff8a9a, { parent: head, pos: [sd * .26, -.08, .35], scale: [1, .6, .35], cast: false, material: new THREE.MeshBasicMaterial({ color: 0xff7a8a, transparent: true, opacity: .32 }) }, 8, 6));
  if (!['helmet', 'turban', 'hood', 'cap', 'feather', 'tricorn'].includes(look.hat) && look.hair !== 'none') { const hc = colorOf(look.hair, pick(rng(idx + 3), [0x2a1a10, 0x5a3a1e, 0xb08a40, 0x1a1a1e, 0x8a4a2a])); mesh(new THREE.SphereGeometry(.465, 14, 9, 0, Math.PI * 2, 0, Math.PI * .46), hc, { parent: head, pos: [0, .03, -.03], outline: 1.04 }); }
  const eyes = [-1, 1].map(s => { const e = new THREE.Group(); e.position.set(s * .17, .08, .36); sph(.1, 0xffffff, { parent: e, cast: false, scale: [1, 1.15, .6] }, 10, 8); const p = sph(.052, 0x15151c, { parent: e, pos: [0, 0, .06], cast: false }, 8, 6); sph(.019, 0xffffff, { parent: p, pos: [.02, .025, .042], cast: false, material: new THREE.MeshBasicMaterial({ color: 0xffffff }) }, 6, 4); e.userData.pupil = p; head.add(e); return e; });
  const brows = [-1, 1].map(s => { const b = box(.2, .045, .05, 0x2a1a10, { parent: head, pos: [s * .17, .28, .4], cast: false }); b.userData.s = s; return b; });
  const smile = mesh(new THREE.TorusGeometry(.12, .022, 6, 12, Math.PI), 0x4a1a14, { parent: head, pos: [0, -.17, .41], cast: false });
  const mouth = sph(.1, 0x4a1010, { parent: head, pos: [0, -.19, .39], cast: false, scale: [1, .1, .5] }, 10, 8);
  if (look.beard) { const bc = colorOf(look.beardColor || look.beard, 0x6a4a2e); sph(.34, bc, { parent: head, pos: [0, -.22, .12], scale: [1, .8, .9], outline: 1.04 }, 12, 8); mouth.position.z = .44; smile.position.z = .46; }
  if (look.mustache) box(.3, .06, .07, 0x3a2a1a, { parent: head, pos: [0, -.1, .45], cast: false });
  const hat = makeHat(look.hat, cloth); hat.position.set(0, .4, 0); head.add(hat);
  const prop = makeProp(look.prop); prop.position.set(0, -.55, .08); if (['sword', 'staff', 'spear', 'torch', 'flag'].includes(look.prop)) prop.rotation.set(-.35, 0, -.3); arms[1].add(prop); arms[1].userData.prop = prop;
  if (look.shield) { const sh = cyl(.36, .36, .07, 12, colorOf(look.shieldColor, 0xb3202f), { parent: arms[0], pos: [-.1, -.5, .22], rot: [Math.PI / 2, 0, 0], outline: 1.08 }); sph(.07, 0xe0b030, { parent: arms[0], pos: [-.1, -.5, .27] }); }
  root.userData = { body, torso, legs, arms, head, eyes, brows, smile, mouth, prop, look };
  root.traverse(o => { if (o.userData && o.userData.outline) o.castShadow = false; });
  return root;
}
const EMO = {
  neutral: { brow: 0, lift: 0, curve: 0, open: 0, shake: 0 }, happy: { brow: .1, lift: .04, curve: 1, open: 0, shake: 0 },
  angry: { brow: -.5, lift: -.05, curve: -1, open: 0, shake: .004 }, scared: { brow: .45, lift: .08, curve: -.3, open: .35, shake: .012 },
  sad: { brow: .35, lift: -.02, curve: -1, open: 0, shake: 0 }, smug: { brow: -.18, lift: .02, curve: .8, open: 0, shake: 0 },
  shocked: { brow: .1, lift: .1, curve: 0, open: .6, shake: .004 },
};
function poseCharacter(ch, st) {
  // st: t, lt (scene-local), action, emotion, mouth (0..1), phase, bump, dur, enter, lookX
  const U = ch.userData, { body, torso, legs, arms, head, eyes, brows, smile, mouth } = U, t = st.t, ph = st.phase, E = EMO[st.emotion] || EMO.neutral;
  const A = st.action, k = st.bump || 0;
  ch.rotation.x = 0; ch.rotation.z = 0; body.position.set(0, 0, 0); torso.rotation.set(0, 0, 0); head.rotation.set(0, 0, 0);
  arms.forEach(a => a.rotation.set(0, 0, 0)); legs.forEach(l => l.rotation.set(0, 0, 0)); torso.position.y = .62; legs.forEach(l => l.scale.y = 1);
  const br = Math.sin(t * 2.6 + ph) * .012; torso.scale.set(1, 1 + br, 1);
  const az = (i, v) => { arms[i].rotation.z = (i === 0 ? -1 : 1) * v; };
  az(0, .16 + Math.sin(t * 1.7 + ph) * .03); az(1, .16 + Math.sin(t * 1.9 + ph) * .03);
  const PR = U.look && U.look.prop, gi = (PR && ['staff', 'spear', 'flag', 'sword', 'torch', 'cannon'].includes(PR)) ? 0 : 1, oi = 1 - gi;
  head.rotation.z = Math.sin(t * 1.3 + ph) * .03 + (E.brow > .3 && st.emotion === 'sad' ? .1 : 0); head.rotation.x = st.emotion === 'sad' ? .18 : 0;
  head.rotation.y = st.lookX || 0;
  const walk = t * (A === 'run' ? 9.5 : 6.2) + ph;
  if (A === 'talk') { arms[gi].rotation.x = -.9 + Math.sin(t * 4.2 + ph) * .4 - k * .6; az(gi, .45); arms[oi].rotation.x = -.15 + Math.sin(t * 3.1 + ph) * .1; head.rotation.x += Math.sin(t * 3.4 + ph) * .05 + k * .08; }
  else if (A === 'march' || A === 'walk' || A === 'run') { const s = A === 'run' ? .95 : .65; legs[0].rotation.x = Math.sin(walk) * s; legs[1].rotation.x = -Math.sin(walk) * s; arms[0].rotation.x = -Math.sin(walk) * s * .8; arms[1].rotation.x = Math.sin(walk) * s * .8; body.position.y = Math.abs(Math.sin(walk)) * .1; if (A === 'run') ch.rotation.x = .18; }
  else if (A === 'fight') { const p = Math.sin(t * 7 + ph); arms[1].rotation.x = -1.2 + p * 1.1; az(1, .3); arms[0].rotation.x = -.9 - p * .3; body.position.z = p * .22; torso.rotation.y = p * .3; legs[0].rotation.x = p * .3; legs[1].rotation.x = -p * .3; }
  else if (A === 'cheer') { const j = Math.abs(Math.sin(t * 6 + ph)); body.position.y = j * .4; az(0, 2.6 + Math.sin(t * 12 + ph) * .2); az(1, 2.6 + Math.sin(t * 12 + ph + 1) * .2); legs[0].rotation.x = -j * .3; legs[1].rotation.x = j * .3; }
  else if (A === 'bow') { const b = Math.sin(clamp(st.lt / Math.max(st.dur, 1)) * Math.PI); ch.rotation.x = .9 * smooth(Math.min(1, b * 2.2)); arms[0].rotation.x = .3; arms[1].rotation.x = .3; }
  else if (A === 'point') { arms[1].rotation.x = -1.55 + Math.sin(t * 3) * .04; az(1, .1); torso.rotation.y = -.15; head.rotation.y -= .1; }
  else if (A === 'fall') { const f = smooth(st.lt / .7); ch.rotation.x = -1.35 * f; body.position.y = -.25 * f; az(0, 1.6 * f); az(1, 1.6 * f); }
  else if (A === 'kneel') { const f = smooth(st.lt / .5); body.position.y = -.38 * f; legs[0].rotation.x = -1.2 * f; legs[1].rotation.x = -.4 * f; head.rotation.x += .25 * f; }
  else if (A === 'think') { arms[1].rotation.x = -2.1; az(1, -.2); head.rotation.z += .12; head.rotation.x += .1; arms[0].rotation.x = -.6; }
  else if (A === 'shrug') { const s = Math.sin(clamp(st.lt / 1.2) * Math.PI); az(0, .5 + s * .6); az(1, .5 + s * .6); torso.position.y = .62 + s * .05; head.rotation.z += s * .15; }
  else if (A === 'sneak') { ch.rotation.x = .22; legs[0].rotation.x = Math.sin(walk * .6) * .4; legs[1].rotation.x = -Math.sin(walk * .6) * .4; }
  const sh = E.shake; if (sh) { ch.position.x += Math.sin(t * 61 + ph) * sh; }
  // face
  brows.forEach(b => { const s = b.userData.s; b.rotation.z = -s * E.brow * .9 * (st.emotion === 'smug' && s > 0 ? -1.6 : 1); b.position.y = .28 + E.lift + (st.emotion === 'smug' && s > 0 ? .05 : 0); });
  const open = Math.max(E.open, st.mouth || 0);
  mouth.visible = open > .04; mouth.scale.set(.9 + open * .25, .1 + open * 1.2, .5); smile.visible = !mouth.visible;
  smile.rotation.z = E.curve >= 0 ? Math.PI : 0; smile.scale.set(1, Math.abs(E.curve) * .9 + .12, 1);
  const lx = st.gaze || 0; eyes.forEach(e => { e.userData.pupil.position.x = lx * .04; });
  const blink = ((t + ph * 3) % 3.6) < .12; eyes.forEach(e => e.scale.y = blink ? .1 : 1);
  const cloth = U.prop && U.prop.userData.cloth; if (cloth) cloth.rotation.y = Math.sin(t * 5) * .2;
}

// ----------------------------------------------------------------- crowds & fx
function makeCrowd(r, n, c1, c2, rowsDir) {
  const g = new THREE.Group(), bodyG = new THREE.CylinderGeometry(.28, .3, .9, 6), headG = new THREE.SphereGeometry(.24, 8, 6), spearG = new THREE.CylinderGeometry(.025, .025, 2.2, 4);
  const bodies = new THREE.InstancedMesh(bodyG, mat(0xffffff), n), heads = new THREE.InstancedMesh(headG, mat(0xe3ad7e), n), spears = new THREE.InstancedMesh(spearG, mat(0x6a4a2e), n);
  bodies.castShadow = heads.castShadow = spears.castShadow = true;
  const col = new THREE.Color(), pos = [];
  for (let i = 0; i < n; i++) { const row = Math.floor(i / 14), c = i % 14, side = i % 2; pos.push({ x: (c - 6.5) * 1.5 + (r() - .5) * .5, z: row * 1.6 + (r() - .5) * .5, ph: r() * 6.28, s: .9 + r() * .2 }); col.setHex(i % 5 === 0 ? c2 : c1); bodies.setColorAt(i, col); }
  g.add(bodies, heads, spears); g.userData = { bodies, heads, spears, pos, n };
  return g;
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
function updateCrowd(g, t, marching) {
  const { bodies, heads, spears, pos, n } = g.userData;
  for (let i = 0; i < n; i++) { const o = pos[i], bob = marching ? Math.abs(Math.sin(t * 5 + o.ph)) * .12 : Math.sin(t * 1.6 + o.ph) * .02;
    _p.set(o.x, .75 * o.s + bob, o.z); _q.identity(); _s.set(o.s, o.s, o.s); _m.compose(_p, _q, _s); bodies.setMatrixAt(i, _m);
    _p.set(o.x, 1.42 * o.s + bob, o.z); _m.compose(_p, _q, _s); heads.setMatrixAt(i, _m);
    _p.set(o.x + .42, 1.2 + bob, o.z); _e.set(0, 0, -.06 + Math.sin(t * 5 + o.ph) * (marching ? .03 : 0)); _q.setFromEuler(_e); _s.set(1, 1, 1); _m.compose(_p, _q, _s); spears.setMatrixAt(i, _m); }
  bodies.instanceMatrix.needsUpdate = heads.instanceMatrix.needsUpdate = spears.instanceMatrix.needsUpdate = true; if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
}
function makeFx(kind, r) {
  const n = kind === 'smoke' ? 0 : 500, g = new THREE.Group();
  if (kind === 'smoke') { const puffs = []; for (let i = 0; i < 16; i++) { const m = sph(1.4, 0x555a60, { cast: false, receive: false, material: new THREE.MeshBasicMaterial({ color: 0x4a4e54, transparent: true, opacity: .3, fog: true, depthWrite: false }) }, 8, 6); m.userData = { x: (r() - .5) * 60, z: -12 - r() * 18, ph: r(), sp: .5 + r() * .5 }; g.add(m); puffs.push(m); } g.userData.puffs = puffs; g.userData.kind = 'smoke'; return g; }
  const pos = new Float32Array(n * 3), seeds = []; for (let i = 0; i < n; i++) seeds.push([r(), r(), r()]);
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const cfg = { snow: [0xffffff, 6], rain: [0xb8c8e0, 2.2], dust: [0xe8d8b0, 3.5], embers: [0xffa040, 4.5], sparks: [0xffd070, 4.5] }[kind] || [0xffffff, 4];
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: cfg[0], size: cfg[1] * (W / 1080) * (PORTRAIT ? 1 : .8), sizeAttenuation: false, transparent: true, opacity: .85, fog: false })); pts.frustumCulled = false; g.add(pts); g.userData = { kind, pts, seeds, n }; return g;
}
function updateFx(g, t) {
  const u = g.userData;
  if (u.kind === 'smoke') { u.puffs.forEach(p => { const k = (t * .06 * p.userData.sp + p.userData.ph) % 1; p.position.set(p.userData.x + Math.sin(k * 6) * 2, 1 + k * 16, p.userData.z); p.scale.setScalar(.6 + k * 2.2); p.material.opacity = .32 * Math.sin(k * Math.PI); }); return; }
  const a = u.pts.geometry.attributes.position;
  for (let i = 0; i < u.n; i++) { const s = u.seeds[i]; let x, y, z;
    if (u.kind === 'snow' || u.kind === 'rain') { const sp = u.kind === 'rain' ? 22 : 1.6 + s[2]; y = 14 - ((t * sp + s[1] * 14) % 14); x = (s[0] - .5) * 36 + Math.sin(t * .8 + s[2] * 9) * (u.kind === 'snow' ? .6 : 0); z = -8 + (s[2] - .3) * 26; }
    else if (u.kind === 'embers' || u.kind === 'sparks') { const k = (t * .35 * (.5 + s[2]) + s[1]) % 1; x = (s[0] - .5) * 3 + Math.sin(k * 9 + s[2] * 6) * .6; y = .6 + k * 9; z = 2 + (s[2] - .5) * 3; }
    else { x = ((s[0] * 40 + t * (.4 + s[2])) % 40) - 20; y = .2 + s[1] * 4; z = -10 + (s[2] - .5) * 24; }
    a.setXYZ(i, x, y, z); }
  a.needsUpdate = true;
}

// ----------------------------------------------------------------- map drawing
const mapCache = new Map();
function drawMap(set, sc, lt, dur) {
  const cv = set.group.userData.canvas, ctx = cv.getContext('2d'), w = cv.width, h = cv.height, key = (sc.places || []).join('|') + set.group.userData.seed;
  let base = mapCache.get(key);
  if (!base) {
    base = document.createElement('canvas'); base.width = w; base.height = h; const c = base.getContext('2d'), r = rng(set.group.userData.seed);
    const g = c.createRadialGradient(w / 2, h / 2, h * .2, w / 2, h / 2, w * .62); g.addColorStop(0, '#f0deb0'); g.addColorStop(1, '#cfae78'); c.fillStyle = g; c.fillRect(0, 0, w, h);
    c.fillStyle = '#b9d0d0'; c.globalAlpha = .35; c.fillRect(0, 0, w, h); c.globalAlpha = 1;
    for (let k = 0; k < 5; k++) { const cx = w * (.12 + r() * .76), cy = h * (.15 + r() * .7), R = 140 + r() * 170; c.beginPath(); for (let a = 0; a <= 64; a++) { const th = a / 64 * Math.PI * 2, rr = R * (.65 + .5 * vnoise(Math.cos(th) * 2 + k * 7, Math.sin(th) * 2 + k * 3, 5)); c.lineTo(cx + Math.cos(th) * rr * 1.3, cy + Math.sin(th) * rr * .85); } c.closePath(); c.fillStyle = k % 2 ? '#d7c48a' : '#c9b777'; c.fill(); c.lineWidth = 6; c.strokeStyle = '#7a5a30'; c.stroke(); }
    c.strokeStyle = 'rgba(90,60,30,.25)'; c.lineWidth = 2; for (let i = 1; i < 12; i++) { c.beginPath(); c.moveTo(i * w / 12, 0); c.lineTo(i * w / 12, h); c.stroke(); c.beginPath(); c.moveTo(0, i * h / 8); c.lineTo(w, i * h / 8); c.stroke(); }
    c.lineWidth = 14; c.strokeStyle = '#6a4a28'; c.strokeRect(10, 10, w - 20, h - 20);
    const pts = (sc.places && sc.places.length ? sc.places : ['', '']).slice(0, 4).map((p, i, a) => { const f = i / Math.max(a.length - 1, 1); return PORTRAIT ? { x: w * (.3 + .4 * r()), y: h * (.14 + .72 * f), name: p } : { x: w * (.14 + .72 * f) + (r() - .5) * 60, y: h * (.3 + .4 * r()), name: p }; });
    base._pts = pts; mapCache.set(key, base);
  }
  ctx.drawImage(base, 0, 0); const pts = base._pts, p = easeOut(clamp(lt / Math.max(dur * .8, 1)));
  if (pts.length > 1) {
    const segs = pts.length - 1, total = p * segs; ctx.lineWidth = 12; ctx.strokeStyle = '#b3202f'; ctx.setLineDash([26, 18]); ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < segs; i++) { const f = clamp(total - i); if (f <= 0) break; const a = pts[i], b = pts[i + 1], mx = (a.x + b.x) / 2, my = Math.min(a.y, b.y) - 90; const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f - Math.sin(f * Math.PI) * 90 * 0 ; ctx.lineTo(x, y); }
    ctx.stroke(); ctx.setLineDash([]); const i = Math.min(segs - 1, Math.floor(total)), f = clamp(total - i), a = pts[i], b = pts[i + 1], x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f; ctx.fillStyle = '#b3202f'; ctx.beginPath(); ctx.arc(x, y, 22 + Math.sin(lt * 8) * 3, 0, 7); ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 5; ctx.stroke();
  }
  pts.forEach((q, i) => { const pop = backOut((lt - i * .35) / .4); if (pop <= 0) return; ctx.save(); ctx.translate(q.x, q.y); ctx.scale(pop, pop); ctx.fillStyle = '#2a1a10'; ctx.beginPath(); ctx.arc(0, 0, 18, 0, 7); ctx.fill(); ctx.fillStyle = '#e0b030'; ctx.beginPath(); ctx.arc(0, 0, 9, 0, 7); ctx.fill();
    if (q.name) { ctx.font = '800 ' + (PORTRAIT ? 56 : 44) + 'px Poppins, sans-serif'; ctx.textAlign = 'center'; ctx.lineWidth = 10; ctx.strokeStyle = '#f0deb0'; ctx.strokeText(q.name.toUpperCase(), 0, -34); ctx.fillStyle = '#3a2214'; ctx.fillText(q.name.toUpperCase(), 0, -34); } ctx.restore(); });
  set.group.userData.tex.needsUpdate = true;
}

// ----------------------------------------------------------------- camera rigs
function rig(shot, lt, dur, ctx) {
  const p = clamp(lt / Math.max(dur, .1)), e = smooth(p), dm = PORTRAIT ? (ctx.n >= 3 ? 1.15 : ctx.n === 2 ? .92 : .62) : 1, sp = ctx.speaker, cx = ctx.cx;
  let pos, look, fov = PORTRAIT ? 46 : 36;
  switch (shot) {
    case 'closeup': pos = [sp.x + lerp(.7, .3, e), lerp(1.95, 1.8, e), PORTRAIT ? lerp(5.9, 4.9, e) : lerp(5, 4, e)]; look = [sp.x, 1.7, 0]; break;
    case 'medium': pos = [cx + lerp(-.6, .6, e), lerp(2.1, 1.9, e), lerp(7.6, 6.4, e) * dm]; look = [cx, 1.6, 0]; break;
    case 'orbit': { const a = lerp(-.6, .6, e), R = 9.5 * dm; pos = [cx + Math.sin(a) * R, 2.8, Math.cos(a) * R]; look = [cx, 1.5, 0]; break; }
    case 'dolly_in': pos = [cx, 2.4, lerp(13, 7.5, e) * dm]; look = [cx, 1.6, 0]; break;
    case 'dolly_out': pos = [cx, 2.2, lerp(6, 12.5, e) * dm]; look = [cx, 1.6, 0]; break;
    case 'crane': pos = [cx, lerp(8, 2.4, e), lerp(13, 9, e) * dm]; look = [cx, lerp(.4, 1.6, e), 0]; break;
    case 'low_hero': pos = [cx, lerp(.45, .9, e), lerp(7.2, 6, e) * dm]; look = [cx, 2.3, 0]; break;
    case 'pan': pos = [cx + lerp(-5, 5, e), 2.4, 10 * dm]; look = [cx + lerp(-5, 5, e) * .6, 1.6, 0]; break;
    case 'top_down': pos = [0, lerp(31, 27, e) * (PORTRAIT ? 1.45 : 1), lerp(7, 3, e)]; look = [0, 0, -6]; fov = 42; break;
    default: pos = [cx + lerp(-.8, .8, e), lerp(2.7, 2.3, e), lerp(11.5, 9.6, e) * dm]; look = [cx, 1.5, 0];
  }
  return { pos, look, fov };
}

// ----------------------------------------------------------------- overlay (DOM, deterministic)
const $ = id => document.getElementById(id);
let capChunks = [], lastChunk = -2, chunkKey = '';
function buildChunks(words) {
  const mx = PORTRAIT ? 3 : 5, mc = PORTRAIT ? 17 : 38, out = []; let cur = [];
  for (const w of words) { const txt = cur.concat([w]).map(x => x[2]).join(' '); if (cur.length && (cur.length >= mx || txt.length > mc || /[.!?]$/.test(cur[cur.length - 1][2]))) { out.push(cur); cur = [w]; } else cur.push(w); }
  if (cur.length) out.push(cur); return out.map(ws => ({ ws, start: ws[0][0], end: ws[ws.length - 1][1] }));
}
function overlay(t, sc, lt, dur) {
  const acc = '#' + new THREE.Color(colorOf(TL.accent, 0xff5a1f)).getHexString(), U = W / 1080 * (PORTRAIT ? 1 : .75);
  const wrap = $('wrap'); wrap.style.width = W + 'px'; wrap.style.height = H + 'px';
  const isT = !!sc.thumb;
  $('thumb').style.display = isT ? 'block' : 'none';
  if (isT) { ['cap', 'chip', 'chapter', 'cta', 'brand', 'fade', 'wipe', 'rays'].forEach(i => $(i).style.display = 'none'); $('vig').style.display = 'block'; return; }
  ['cap', 'chip', 'chapter', 'cta', 'brand', 'fade'].forEach(i => $(i).style.display = 'block');
  // captions
  let ci = -1; for (let i = 0; i < capChunks.length; i++) { const c = capChunks[i], nxt = capChunks[i + 1]; if (t >= c.start - .03 && (t <= c.end + .45 || (nxt && t < nxt.start))) { ci = i; if (!nxt || t < nxt.start - .03) break; } }
  const cap = $('cap'); cap.style.fontSize = (PORTRAIT ? 62 * U : 54 * U * 1.33) + 'px'; cap.style.bottom = 'auto'; cap.style.top = (PORTRAIT ? H * .66 : H * .86) + 'px';
  if (ci !== lastChunk) { lastChunk = ci; cap.innerHTML = ci < 0 ? '' : capChunks[ci].ws.map(w => `<span>${w[2].replace(/</g, '&lt;')}</span>`).join(''); }
  if (ci >= 0) { const c = capChunks[ci], pop = backOut((t - c.start) / .14); cap.style.transform = `scale(${lerp(.82, 1, clamp(pop, 0, 1.1))})`; [...cap.children].forEach((s, i) => { const w = c.ws[i], on = t >= w[0] && t < w[1] + .02; s.style.color = on ? acc : '#fff'; s.style.transform = on ? 'scale(1.14)' : 'scale(1)'; }); }
  // brand
  const br = $('brand'); br.textContent = PORTRAIT ? (TL.channel || '') : ''; br.style.color = acc; br.style.fontSize = 34 * U + 'px'; br.style.top = H * .045 + 'px';
  // label chip
  const chip = $('chip'); if (sc.label && lt > .3 && lt < Math.min(dur - .2, 4.2)) {
    const inn = easeOut((lt - .3) / .45), out = easeOut((lt - Math.min(dur - .2, 4.2) + .45) / .45);
    chip.textContent = sc.label; chip.style.background = acc; chip.style.fontSize = 40 * U * (PORTRAIT ? 1 : 1.2) + 'px'; chip.style.top = (PORTRAIT ? H * .105 : H * .075) + 'px';
    const wpx = chip.offsetWidth || 400; chip.style.transform = `translateX(${lerp(-wpx - 20, PORTRAIT ? 48 : 70, inn) - (out > 0 ? out * (wpx + 120) : 0)}px) rotate(-1.5deg)`; chip.style.display = 'block';
  } else chip.style.display = 'none';
  // chapter card
  const ch = $('chapter'); if (sc.chapter && lt < 4.6) { const a = lt < .6 ? easeOut(lt / .6) : (lt > 3.9 ? 1 - easeOut((lt - 3.9) / .7) : 1);
    ch.innerHTML = `<div style="color:${acc};font-size:${.42}em">CHAPTER ${sc.chapter.no}</div><div>${String(sc.chapter.title).replace(/</g, '&lt;')}</div>`; ch.style.fontSize = 76 * U * (PORTRAIT ? .8 : 1.15) + 'px'; ch.style.top = H * .24 + 'px'; ch.style.opacity = a; ch.style.transform = `translateY(${(1 - a) * 30}px)`; ch.style.display = 'block'; } else ch.style.display = 'none';
  // end call to action
  const cta = $('cta'); const vd = VID.duration; if (TL.cta && vd > 8 && t > vd - 2.6 && t < vd - .1) { const s = backOut((t - (vd - 2.6)) / .3); cta.textContent = 'FOLLOW FOR MORE HISTORY'; cta.style.background = acc; cta.style.fontSize = 44 * U + 'px'; cta.style.top = H * (PORTRAIT ? .2 : .18) + 'px'; cta.style.transform = `translateX(-50%) scale(${s})`; cta.style.display = 'block'; } else cta.style.display = 'none';
  // dips and flashes
  const wp = $('wipe'), si = VID.scenes.indexOf(sc); if (si > 0 && !sc.impact && lt < .3) { const k = lt / .3; wp.style.display = 'block'; wp.style.background = `linear-gradient(100deg, rgba(0,0,0,0) 0%, ${acc} 38%, ${acc} 62%, rgba(0,0,0,0) 100%)`; wp.style.transform = `translateX(${lerp(-110, 110, k)}%)`; wp.style.opacity = .85; } else wp.style.display = 'none';
  const rays = $('rays'), tm = sc.time || active.set.time || DEFAULT_TIME[active.set.name] || 'day', showRays = (tm === 'day' || tm === 'dawn' || tm === 'dusk') && !active.set.indoor && !active.set.map; rays.style.display = showRays ? 'block' : 'none'; if (showRays) { rays.style.transform = `translateX(${Math.sin(t * .22) * 4}%)`; rays.style.opacity = tm === 'day' ? .55 : .8; }
  const f = $('fade'); let o = 0, col = '#000'; if (lt < .16 && si > 0 && sc.impact) { o = .8 * (1 - lt / .16); col = '#fff'; } if (t < .5) { o = Math.max(o, 1 - t / .5); col = '#000'; } if (t > vd - .45) { o = Math.max(o, (t - (vd - .45)) / .45); col = '#000'; }
  f.style.background = col; f.style.opacity = clamp(o);
}

// ----------------------------------------------------------------- stage state
const setCache = new Map(), charPool = new Map(); let active = { idx: -1 }, castRoot, crowds = {}, fxCache = new Map(), wordIdx = 0;
const DEFAULT_LOOKS = [{ hat: 'crown', skin: 'tan', cloth: 'crimson', beard: true, prop: 'staff' }, { hat: 'helmet', skin: 'pale', cloth: 'blue', prop: 'sword', shield: true }, { hat: 'hood', skin: 'brown', cloth: 'green', prop: 'scroll' }, { hat: 'turban', skin: 'tan', cloth: 'teal', mustache: true }];

function charFor(id, i) {
  if (!charPool.has(id)) { const look = (VID.characters || []).find(c => c.id === id) || DEFAULT_LOOKS[i % DEFAULT_LOOKS.length]; const ch = makeCharacter(look.look || look, hashStr(id)); ch.userData.phase = (hashStr(id) % 628) / 100; charPool.set(id, ch); castRoot.add(ch); ch.visible = false; }
  return charPool.get(id);
}
function getSet(sc, idx) {
  const name = SETTINGS[sc.setting] ? sc.setting : 'plains', variant = (sc.variant ?? (idx % 2)), key = name + '#' + variant;
  if (!setCache.has(key)) { const r = rng(hashStr(VID.id + key)); terrH = null; const s = SETTINGS[name](r); s.group.visible = false; s.name = name; s.key = key; scene.add(s.group); setCache.set(key, s); }
  return setCache.get(key);
}
function activate(idx) {
  const sc = VID.scenes[idx]; if (!sc) return; const set = getSet(sc, idx);
  setCache.forEach(s => s.group.visible = false); set.group.visible = true;
  charPool.forEach(c => c.visible = false);
  Object.values(crowds).forEach(c => c.visible = false);
  fxCache.forEach(f => f.visible = false);
  setTime(sc.time || set.time || DEFAULT_TIME[set.name] || 'day');
  const fxk = sc.fx && sc.fx !== 'none' ? sc.fx : set.fx; if (fxk) { if (!fxCache.has(fxk)) { const f = makeFx(fxk, rng(hashStr(fxk))); scene.add(f); fxCache.set(fxk, f); } fxCache.get(fxk).visible = true; }
  active = { idx, set, sc, fx: fxk ? fxCache.get(fxk) : null };
  const ex = sc.extras || 'none';
  if (ex === 'army' || ex === 'few') {
    if (!crowds.A) { const r = rng(11); crowds.A = makeCrowd(r, 70, 0x2f5fa8, 0xe0b030); crowds.B = makeCrowd(rng(12), 70, 0xb3202f, 0x2a2a30); crowds.F = makeCrowd(rng(13), 14, 0x7a5232, 0x3f8f4f); scene.add(crowds.A, crowds.B, crowds.F); }
    if (ex === 'army') { crowds.A.position.set(-13, 0, -23); crowds.B.position.set(13, 0, -23); crowds.B.rotation.y = 0; crowds.A.visible = crowds.B.visible = true; } else { crowds.F.position.set(0, 0, -10); crowds.F.visible = true; }
  }
}
function placeCast(sc, set, lt, dur) {
  const cast = sc.cast || [], n = Math.min(cast.length, 4); if (set.map) { charPool.forEach(c => c.visible = false); return { speaker: { x: 0 }, cx: 0, n: 0 }; }
  const L = { 1: [0], 2: [-1.55, 1.55], 3: [-2.9, 0, 2.9], 4: [-4.4, -1.45, 1.45, 4.4] }[n] || [], k = PORTRAIT ? (n <= 2 ? .6 : .4) : 1; let speaker = { x: 0 }, sp = false;
  const t = active.t;
  cast.slice(0, 4).forEach((c, i) => {
    const ch = charFor(c.id || ('c' + i), i); ch.visible = true; const x0 = L[i] * k, act = c.action || (c.talk ? 'talk' : 'idle');
    let x = x0, z = (c.z || 0), y = set.platform || 0, ry = n === 1 ? .12 : -Math.sign(x0 || .01) * .4;
    if (act === 'march' || act === 'walk' || act === 'run') { const sp2 = (act === 'run' ? 3 : 1.6); x = x0 + (-1 + 2 * clamp(lt / Math.max(dur, 1))) * sp2 * Math.min(dur, 4) / 2 * .6 * (PORTRAIT ? .6 : 1); ry = Math.PI / 2 * .5 * Math.sign(1); ry = .9; }
    const enter = backOut((lt - i * .12) / .45); ch.position.set(x, y, z); ch.rotation.y = ry; ch.scale.setScalar(Math.max(.001, enter) * (c.scale || 1));
    const spk = act === 'talk'; if (spk && !sp) { speaker = { x }; sp = true; }
    // mouth from word timings
    let m = 0, bump = 0; if (spk) { while (wordIdx > 0 && VID.words[wordIdx][0] > t) wordIdx--; while (wordIdx < VID.words.length - 1 && VID.words[wordIdx + 1][0] <= t) wordIdx++; const w = VID.words[wordIdx]; if (w && t >= w[0] && t <= w[1] + .03) { const p = (t - w[0]) / Math.max(.08, w[1] - w[0]), syl = Math.max(1, Math.round(w[2].length / 3)); m = .3 + .7 * Math.abs(Math.sin(Math.PI * p * syl)); bump = Math.exp(-(t - w[0]) * 7); } }
    poseCharacter(ch, { t, lt, dur, action: act, emotion: c.emotion || 'neutral', mouth: m, phase: ch.userData.phase, bump, lookX: n > 1 ? -Math.sign(x0 || .01) * .4 : 0, gaze: n > 1 ? -Math.sign(x0 || .01) : 0 });
  });
  if (!sp && n) speaker = { x: L[0] * k };
  const cx = n ? (L[0] + L[n - 1]) / 2 * k : 0; return { speaker, cx, n };
}
function animateSet(set, t, lt, sc) {
  const u = set.group.userData;
  if (u.water) { const p = u.water.geometry.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i); p.setY(i, Math.sin(x * .09 + t * 1.3) * .55 + Math.sin(z * .12 + t * 1.0) * .45 + Math.sin((x + z) * .05 + t * .6) * .6); } p.needsUpdate = true; }
  if (u.sail) u.sail.rotation.y = Math.sin(t * 1.4) * .06;
  set.group.traverse(o => { if (o.userData && o.userData.drift) o.position.x = Math.sin(t * .02) * 12; if (o.userData && o.userData.cloth) o.userData.cloth.rotation.y = Math.sin(t * 4 + o.id) * .25; });
  if (u.fire) { const f = u.fire.userData; f.flame.scale.set(1 + Math.sin(t * 17) * .12, 1 + Math.sin(t * 23) * .25, 1 + Math.sin(t * 13) * .12); f.light.intensity = 24 + Math.sin(t * 19) * 5 + Math.sin(t * 7) * 3; }
  if (u.light) u.light.intensity = 55 + Math.sin(t * 15) * 6;
  if (set.map) drawMap(set, sc, lt, sc.end - sc.start);
}

window.initStage = async (tl, vid) => {
  TL = tl; VID = tl.videos.find(v => v.id === vid); W = VID.w || tl.w; H = VID.h || tl.h; PORTRAIT = H > W;
  const O = Object.assign({ aa: true, shadow: 2048, pcf: true }, tl.opts || {});
  renderer = new THREE.WebGLRenderer({ antialias: O.aa, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1); renderer.setSize(W, H); renderer.shadowMap.enabled = true; renderer.shadowMap.type = O.pcf ? THREE.PCFSoftShadowMap : THREE.BasicShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const wrap = $('wrap'); wrap.insertBefore(renderer.domElement, wrap.firstChild);
  scene = new THREE.Scene(); scene.fog = new THREE.FogExp2(0xcfe6f7, .01);
  camera = new THREE.PerspectiveCamera(36, W / H, .1, 900);
  hemi = new THREE.HemisphereLight(0xbfdcff, 0x7a8a5a, 1); scene.add(hemi);
  sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.castShadow = true; sun.shadow.mapSize.set(O.shadow, O.shadow); const sc2 = sun.shadow.camera; sc2.left = -24; sc2.right = 24; sc2.top = 22; sc2.bottom = -22; sc2.near = 1; sc2.far = 90; sun.shadow.bias = -.0004; sun.shadow.normalBias = .03; sun.target.position.set(0, 0, -6); scene.add(sun, sun.target);
  fillLight = new THREE.DirectionalLight(0xffffff, .55); fillLight.position.set(3, 4, 14); scene.add(fillLight);
  sky = new THREE.Mesh(new THREE.SphereGeometry(450, 24, 12), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: { top: { value: new THREE.Color(0x4a8fe0) }, hor: { value: new THREE.Color(0xcfe6f7) } }, vertexShader: 'varying vec3 vP;void main(){vP=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'varying vec3 vP;uniform vec3 top;uniform vec3 hor;void main(){float h=clamp(vP.y,0.,1.);gl_FragColor=vec4(mix(hor,top,smoothstep(0.,.55,h)),1.);}' }));
  scene.add(sky);
  birds = new THREE.Group(); for (let i = 0; i < 6; i++) { const b = new THREE.Group(); const wl = box(.9, .04, .32, 0x2a2a30, { parent: b, pos: [-.45, 0, 0], cast: false, receive: false }), wr = box(.9, .04, .32, 0x2a2a30, { parent: b, pos: [.45, 0, 0], cast: false, receive: false }); b.userData = { wl, wr, ph: i * 1.3, sp: 3 + (i % 3) * .6, y: 17 + (i % 4) * 3, z: -45 - (i % 3) * 14, off: i * 22 }; birds.add(b); } scene.add(birds);
  { const st = new Float32Array(500 * 3), r2 = rng(99); for (let i = 0; i < 500; i++) { const a = r2() * 6.283, e2 = .08 + r2() * 1.2; st[i * 3] = Math.cos(a) * Math.cos(e2) * 420; st[i * 3 + 1] = Math.sin(e2) * 420; st[i * 3 + 2] = Math.sin(a) * Math.cos(e2) * 420; }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(st, 3)); stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, fog: false, transparent: true, opacity: .9 })); scene.add(stars); }
  { const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d'), gr = x.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(.25, 'rgba(255,240,200,.45)'); gr.addColorStop(1, 'rgba(255,220,160,0)'); x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
    sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true })); sunGlow.scale.set(260, 260, 1); scene.add(sunGlow); }
  sunDisc = new THREE.Mesh(new THREE.SphereGeometry(16, 16, 12), new THREE.MeshBasicMaterial({ color: 0xfff6c8, fog: false })); scene.add(sunDisc);
  castRoot = new THREE.Group(); scene.add(castRoot);
  capChunks = buildChunks(VID.words || []); VID.words = VID.words || [];
  await document.fonts.load('800 40px Poppins'); await document.fonts.load('600 40px Poppins'); await document.fonts.ready;
  return { w: W, h: H };
};

window.renderAt = (t) => {
  const idx = Math.max(0, VID.scenes.findIndex(s => t >= s.start && t < s.end)), sc = VID.scenes[idx >= 0 ? idx : VID.scenes.length - 1];
  const i2 = VID.scenes.indexOf(sc); if (active.idx !== i2) activate(i2);
  active.t = t; const dur = sc.end - sc.start, lt = t - sc.start;
  animateSet(active.set, t, lt, sc);
  const ctx = placeCast(sc, active.set, lt, dur);
  if (active.fx) updateFx(active.fx, t);
  Object.entries(crowds).forEach(([k, c]) => { if (c.visible) updateCrowd(c, t, sc.cast && sc.cast.some(x => x.action === 'march' || x.action === 'run') || sc.extras === 'army'); });
  const shot = sc.camera || (active.set.map ? 'top_down' : 'wide'), R = rig(shot, lt, dur, ctx);
  const sh = (.012 + (sc.impact ? .09 * Math.exp(-lt * 6) : 0)), tt = t * 1.7;
  camera.fov = R.fov + 11 * Math.exp(-lt * 6.5) + (sc.impact ? 6 * Math.exp(-lt * 9) : 0); camera.updateProjectionMatrix();
  camera.position.set(R.pos[0] + Math.sin(tt * 3.1) * sh, R.pos[1] + Math.sin(tt * 4.3 + 1) * sh, R.pos[2] + Math.sin(tt * 2.7 + 2) * sh * .5);
  camera.lookAt(R.look[0] + Math.sin(tt * 3.7) * sh * .5, R.look[1], R.look[2]);
  if (sc.thumb) { const cxx = sc.thumb.cam ? sc.thumb.cam[0] : 0; camera.position.set(cxx, 1.5, 4.6); camera.lookAt(cxx, 1.55, 0); camera.fov = 42; camera.updateProjectionMatrix(); const th = $('thumb'); th.innerHTML = thumbHtml(sc.thumb); }
  camera.rotateZ(Math.sin(t * .35) * .006 + (shot === 'low_hero' ? .035 : 0) + (sc.impact ? .05 * Math.exp(-lt * 7) : 0));
  birds.children.forEach(b => { const u = b.userData, x = ((t * u.sp + u.off) % 140) - 70; b.position.set(x, u.y + Math.sin(t * .8 + u.ph) * 1.2, u.z); const f = Math.sin(t * 9 + u.ph) * .6; u.wl.rotation.z = f; u.wr.rotation.z = -f; u.wl.position.y = Math.sin(f) * .2; u.wr.position.y = Math.sin(f) * .2; });
  renderer.render(scene, camera);
  overlay(t, sc, lt, dur);
  return true;
};
function thumbHtml(th) {
  const acc = '#' + new THREE.Color(colorOf(TL.accent, 0xff5a1f)).getHexString(), lines = String(th.text || '').toUpperCase().split(/\s+/).reduce((a, w) => { const l = a[a.length - 1]; if (l && (l + ' ' + w).length <= 11) a[a.length - 1] = l + ' ' + w; else a.push(w); return a; }, []).slice(0, 3);
  const fs = lines.length > 2 ? 150 : 190;
  return `<div style="position:absolute;left:5%;top:50%;transform:translateY(-50%);font-family:Poppins;font-weight:800;font-size:${fs}px;line-height:.95;color:#fff;-webkit-text-stroke:22px #0b0b10;paint-order:stroke fill;text-shadow:0 10px 0 #0b0b10,0 18px 40px rgba(0,0,0,.6);transform-origin:left center;max-width:62%">${lines.map((l, i) => `<div style="color:${i === lines.length - 1 ? acc : '#fff'}">${l}</div>`).join('')}</div>
  <div style="position:absolute;right:4%;bottom:5%;font-family:Poppins;font-weight:800;font-size:38px;color:${acc};-webkit-text-stroke:8px #0b0b10;paint-order:stroke fill;letter-spacing:.12em">${(TL.channel || '').toUpperCase()}</div>`;
}
window.__ready = true;
