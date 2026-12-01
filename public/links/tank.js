
import * as THREE from "./vendor/three.module.min.js";
export const api = { onPixels: null, onTop: null, onFrame: null, onDown: null }; // onTop draws after glow + dither, so it's always crisp and above the fish

// ===== helpers =====
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const lerp = (a, b, t) => a + (b - a) * t;
const ss = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
const rnd = (a, b) => a + Math.random() * (b - a);
const hash = (i, j) => { let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
function vnoise(x, y) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y) { let s = 0, a = .5; for (let o = 0; o < 5; o++) { s += a * vnoise(x, y); x = x * 2.03 + 17.1; y = y * 2.03 + 9.7; a *= .5; } return s; }

// ===== palette + ordered dither =====
const PAL = [[3,4,8],[10,22,26],[22,44,44],[44,20,16],[92,32,18],[168,56,24],[228,96,32],[255,158,58],[255,212,120],[255,244,222],[200,230,255],[90,200,215],[62,82,210],[140,52,200],[200,42,64],[118,20,32],
  [255,150,185],[255,214,228],[40,130,235],[28,44,150],[235,70,80],[120,190,255],[18,30,90],[250,120,40],
  [40,22,70],[72,28,96],[16,56,66],[96,30,70]]; // last row: dark nebula violets/teals
const LUT = new Uint8Array(32768);
for (let i = 0; i < 32768; i++) {
  const r = (i >> 10) << 3, g = ((i >> 5) & 31) << 3, b = (i & 31) << 3;
  let best = 0, bd = 1e9;
  PAL.forEach((p, k) => { const d = 3 * (r - p[0]) ** 2 + 4 * (g - p[1]) ** 2 + 2 * (b - p[2]) ** 2; if (d < bd) { bd = d; best = k; } });
  LUT[i] = best;
}
const BAYER = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5].map(v => (v / 16 - .5) * 20);

// ===== state =====
const cv = document.getElementById("tank"), ctx = cv.getContext("2d");
const RM = matchMedia("(prefers-reduced-motion: reduce)");
let reduce = RM.matches; RM.addEventListener?.("change", e => reduce = e.matches);
const CAMD = 12, DEPTH = 3.5, FOG = [10, 26, 30];
let keep = null; // keep-out box in tank units (the name block): fish steer around it so they stay visible and tappable
let wy0 = 0, PX, W, H, GW, GH, UNIT, TW, TH, img, buf, bl, sb, tmp, flares, fish = [], fid = 0, qual = 2;

// ===== living sky =====
// Static base (gradient, dust, planet) + three seamlessly tiling nebula layers baked at half resolution,
// resampled every frame with their own drift, colour cycle and a slow breathing swell (parallax depth).
function vnoiseP(x, y, px, py, sd) { // value noise that repeats every px x py lattice cells
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const i0 = ((i % px) + px) % px, j0 = ((j % py) + py) % py, i1 = (i0 + 1) % px, j1 = (j0 + 1) % py;
  const a = hash(i0 + sd, j0), b = hash(i1 + sd, j0), c = hash(i0 + sd, j1), d = hash(i1 + sd, j1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbmP(x, y, px, py, sd) { let s = 0, a = .5; for (let o = 0; o < 5; o++) { s += a * vnoiseP(x, y, px, py, sd + o * 7919); x *= 2; y *= 2; px *= 2; py *= 2; a *= .5; } return s; }

let planetAt, base, mask, sky, layers, cols, LW, LH, skyFull, stars;
const STARC = [[255,255,255],[200,230,255],[255,214,170],[170,240,240],[255,190,220]];
function bakeSky() {
  base = new Uint8ClampedArray(W * H * 3); mask = new Float32Array(W * H * 2);
  sky = new Uint8ClampedArray(W * H * 4).fill(255); skyFull = true;
  const tall = H > W * 1.3, pcx = W * (tall ? .8 : .84), pcy = H * (tall ? .13 : .22), PR = Math.min(W, H) * (tall ? .09 : .075);
  planetAt = { x: pcx * PX, y: pcy * PX, r: PR * PX };
  for (let y = 0, i = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, i += 3, k += 2) {
    const xn = x / W, yn = y / H;
    let r = 3, g = 4 + 6 * yn, b = 9 + 8 * yn;
    const h = hash(x, y + 9999);
    if (h > .994) { const v = (h - .994) / .006 * 80; r += v; g += v; b += v * 1.1; }
    const pdx = (x - pcx) / PR, pdy = (y - pcy) / PR, pd = pdx * pdx + pdy * pdy;
    if (pd < 1) {
      const nz = Math.sqrt(1 - pd), l = clamp(pdx * .62 - pdy * .5 + nz * .6, 0, 1);
      const cx = x % 3 - 1, cy = y % 3 - 1;
      if (l > .1 && cx * cx + cy * cy <= l * l * 3.5) { r = lerp(200, 255, l); g = lerp(60, 150, l); b = lerp(20, 60, l); }
      else { r = 40 + 30 * l; g = 14 + 10 * l; b = 12 + 6 * l; }
      if (pd > .8 && l > .35) { r = 255; g = 170; b = 90; }
    } else if (pd < 2.2) { const v = (1 - (pd - 1) / 1.2) ** 2 * .6; r += 60 * v; g += 20 * v; b += 8 * v; }
    base[i] = r; base[i + 1] = g; base[i + 2] = b;
    mask[k] = ss(.15, .85, yn * .85 + (1 - xn) * .3);     // near dust + halftone: lower left
    mask[k + 1] = ss(.1, .9, (1 - yn) * .7 + xn * .5);    // mid veil: upper right
  }
  LW = Math.ceil(W / 2); LH = Math.ceil(H / 2);
  const m = Math.min(LW, LH);
  layers = [.7, .38, .45].map((sc, L) => {
    const px = Math.max(2, Math.round(LW / (m * sc))), py = Math.max(2, Math.round(LH / (m * sc))), sd = L * 101;
    const T = new Float32Array(LW * LH * 2);
    for (let j = 0, o = 0; j < LH; j++) for (let i = 0; i < LW; i++, o += 2) {
      const X = i / LW * px, Y = j / LH * py;
      const wx = X + 2.2 * fbmP(X, Y, px, py, sd + 1), wy = Y + 2.2 * fbmP(X + 5.2, Y + 1.3, px, py, sd + 2);
      const n = fbmP(wx, wy, px, py, sd);
      if (L === 0) T[o] = ss(.36, .8, n);
      else if (L === 1) T[o] = ss(.47, .85, n);
      else { T[o] = ss(.48, .72, n); T[o + 1] = clamp((n - fbmP(wx + .06, wy - .06, px, py, sd)) * 16, 0, 1) ** 1.6 * ss(.52, .7, n); }
    }
    return T;
  });
  cols = layers.map(() => ({ i0: new Int32Array(W), i1: new Int32Array(W), fx: new Float32Array(W), j0: new Int32Array(H), j1: new Int32Array(H), fy: new Float32Array(H) }));
  stars = Array.from({ length: clamp(Math.round(W * H / 700), 40, 260) }, () => ({
    x: rnd(0, W) | 0, y: rnd(0, H) | 0, b: .25 + .75 * Math.random() ** 2.2, rate: rnd(.4, 3.2), ph: rnd(0, 6.3), c: STARC[Math.random() * STARC.length | 0] }));
  comet = null; shooters = []; debris = [];
}

// additive tint per layer at full density, cycling slowly; warm = colour of the lit halftone dots
const TINT0 = [[9,38,42],[11,25,68],[32,15,60],[8,42,38]], TINT1 = [[60,15,52],[22,28,88],[68,25,15],[70,20,45]];
const WARM = [[220,88,30],[235,70,80],[250,120,40]];
const DRIFT = [[.9, .25, 0], [-1.7, .5, 2], [2.6, -.7, 4]]; // half-res px/s per layer (far -> near) + wobble phase
function cyc(keys, t, T) {
  const p = ((t / T) % 1) * keys.length, i = p | 0, f = ss(0, 1, p - i), a = keys[i], b = keys[(i + 1) % keys.length];
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}
function renderSky(t) {
  const breath = .5 - .5 * Math.cos(t * 2 * Math.PI / 9), br = .8 + .4 * breath * (reduce ? .3 : 1);
  const t0 = cyc(TINT0, t, 80), t1 = cyc(TINT1, t + 30, 110), wc = cyc(WARM, t, 60);
  for (let L = 0; L < 3; L++) { // sample coordinates: breathing scale about the centre, drift + wobble, wrap
    const [vx, vy, ph] = DRIFT[L], s = .5 * (1 + (reduce ? 0 : .015 * breath * (L + 1) / 3)), c = cols[L];
    const ox = vx * t + 3 * Math.sin(t * .05 + ph), oy = vy * t + 2 * Math.sin(t * .04 + ph * 1.3);
    for (let x = 0; x < W; x++) { let u = (x - W / 2) * s + LW / 2 + ox; u = ((u % LW) + LW) % LW; const i = u | 0; c.i0[x] = i * 2; c.i1[x] = ((i + 1) % LW) * 2; c.fx[x] = u - i; }
    for (let y = 0; y < H; y++) { let v = (y - H / 2) * s + LH / 2 + oy; v = ((v % LH) + LH) % LH; const j = v | 0; c.j0[y] = j * LW * 2; c.j1[y] = ((j + 1) % LH) * LW * 2; c.fy[y] = v - j; }
  }
  const [A, B, C] = layers, [ca, cb, cc] = cols, lb = .85 + .3 * breath;
  // ponytail: interlaced (half the rows per frame); the sky moves < 0.1 px/frame so it can't be seen
  for (let y = skyFull ? 0 : fid & 1; y < H; y += skyFull ? 1 : 2) {
    const a0 = ca.j0[y], a1 = ca.j1[y], fa = ca.fy[y], b0 = cb.j0[y], b1 = cb.j1[y], fb = cb.fy[y], c0 = cc.j0[y], c1 = cc.j1[y], fc = cc.fy[y];
    const cy = y % 3 - 1, cy2 = cy * cy;
    for (let x = 0, k = y * W, i = k * 3, m = k * 2, o = k * 4; x < W; x++, i += 3, m += 2, o += 4) {
      let p = ca.i0[x], q = ca.i1[x], f = ca.fx[x], e = A[a0 + p] + (A[a0 + q] - A[a0 + p]) * f, h = A[a1 + p] + (A[a1 + q] - A[a1 + p]) * f;
      const n0 = e + (h - e) * fa;
      p = cb.i0[x]; q = cb.i1[x]; f = cb.fx[x]; e = B[b0 + p] + (B[b0 + q] - B[b0 + p]) * f; h = B[b1 + p] + (B[b1 + q] - B[b1 + p]) * f;
      const n1 = (e + (h - e) * fb) * (.3 + .7 * mask[m + 1]);
      p = cc.i0[x]; q = cc.i1[x]; f = cc.fx[x]; e = C[c0 + p] + (C[c0 + q] - C[c0 + p]) * f; h = C[c1 + p] + (C[c1 + q] - C[c1 + p]) * f;
      const dd = (e + (h - e) * fc) * mask[m] * .85;
      e = C[c0 + p + 1] + (C[c0 + q + 1] - C[c0 + p + 1]) * f; h = C[c1 + p + 1] + (C[c1 + q + 1] - C[c1 + p + 1]) * f;
      const lit = (e + (h - e) * fc) * mask[m] * lb;
      let r = base[i] + (n0 * t0[0] + n1 * t1[0]) * br, g = base[i + 1] + (n0 * t0[1] + n1 * t1[1]) * br, b = base[i + 2] + (n0 * t0[2] + n1 * t1[2]) * br;
      r += (26 - r) * dd; g += (14 - g) * dd; b += (16 - b) * dd; // dust lanes pass in front
      const cx = x % 3 - 1;
      if (lit > .12 && cx * cx + cy2 <= lit * lit * 2.6) { if (lit > .8) { r = 255; g = 190; b = 100; } else { r = wc[0]; g = wc[1]; b = wc[2]; } }
      else if (lit > .15) { r += 40 * lit; g += 12 * lit; }
      sky[o] = r; sky[o + 1] = g; sky[o + 2] = b;
    }
  }
  skyFull = false;
}
function drawStars(t) { // each star pulses at its own rate; a passing comet lights up its neighbours
  const kx = comet ? comet.x : -1e4, ky = comet ? comet.y : -1e4, rm = reduce ? .3 : 1;
  for (const s of stars) {
    const p = .5 + .5 * Math.sin(t * s.rate * rm + s.ph), dx = s.x - kx, dy = s.y - ky;
    const v = s.b * (.3 + .7 * p * p * p) + 1.2 * Math.exp(-(dx * dx + dy * dy) / 500), [r, g, b] = s.c;
    addPx(s.x, s.y, r * v, g * v, b * v);
    if (v > .7) { const w = (v - .7) * .9; addPx(s.x + 1, s.y, r * w, g * w, b * w); addPx(s.x - 1, s.y, r * w, g * w, b * w); addPx(s.x, s.y + 1, r * w, g * w, b * w); addPx(s.x, s.y - 1, r * w, g * w, b * w); }
  }
}
function setPx(x, y, r, g, b) { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; }
function mulPx(x, y, k) { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; buf[i] *= k; buf[i + 1] *= k; buf[i + 2] *= k; }
function addPx(x, y, r, g, b) { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; buf[i] += r; buf[i + 1] += g; buf[i + 2] += b; }
function drawFlares(t) {
  for (const s of flares) {
    const tw = reduce ? .85 : .7 + .3 * Math.sin(t * s.sp + s.ph), L = s.len * tw | 0, [r, g, b] = s.c;
    addPx(s.x, s.y, 255, 255, 255);
    for (let k = 1; k <= L; k++) {
      const a = (1 - k / (L + 1)) ** 2;
      addPx(s.x + k, s.y, r * a, g * a, b * a); addPx(s.x - k, s.y, r * a, g * a, b * a);
      addPx(s.x, s.y + k, r * a, g * a, b * a); addPx(s.x, s.y - k, r * a, g * a, b * a);
    }
    for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) addPx(s.x + dx, s.y + dy, r * .35, g * .35, b * .35);
  }
}

// ===== comet + shooting stars =====
let comet = null, cometT = rnd(3, 6), shooters = [], shootT = rnd(2, 5), debris = [];
const TAIL = 4; // seconds of path kept -> long, fading trail
const plot = (x, y, r, g, b) => addPx(Math.round(x), Math.round(y), r, g, b);
function drawComet(dt) {
  if (!comet && !reduce && (cometT -= dt) < 0) {
    const dir = Math.random() < .5 ? 1 : -1, ang = rnd(.05, .3), sp = Math.max(W, H) * rnd(.08, .1);
    comet = { x: dir > 0 ? -20 : W + 20, y: rnd(.06, .42) * H, vx: Math.cos(ang) * sp * dir, vy: Math.sin(ang) * sp, turn: rnd(-.025, .025) * dir, age: 0, hist: [] };
  }
  const c = comet; if (!c) return;
  c.age += dt;
  const on = c.x > -40 && c.x < W + 40 && c.y < H + 40;
  if (on) {
    const a = c.turn * dt, ca = Math.cos(a), sa = Math.sin(a), vx = c.vx; // gentle arc
    c.vx = vx * ca - c.vy * sa; c.vy = vx * sa + c.vy * ca; c.x += c.vx * dt; c.y += c.vy * dt;
    const h = c.hist[c.hist.length - 1];
    if (!h || Math.abs(c.x - h.x) + Math.abs(c.y - h.y) >= 1) c.hist.push({ x: c.x, y: c.y, t: c.age });
    if (Math.random() < dt * 14) debris.push({ x: c.x, y: c.y, vx: c.vx * .06 + rnd(-2, 2), vy: c.vy * .06 + rnd(-2, 2), age: 0, life: rnd(.8, 2), ph: rnd(0, 6) });
  }
  while (c.hist.length && c.age - c.hist[0].t > TAIL) c.hist.shift();
  if (!on && !c.hist.length) { comet = null; cometT = rnd(18, 34); return; }
  const sp = Math.hypot(c.vx, c.vy), nx = -c.vy / sp, ny = c.vx / sp, sg = ny < 0 ? -1 : 1;
  for (const p of c.hist) {
    const a = (c.age - p.t) / TAIL, f = 1 - a, v = f * f, w = a * TAIL, cu = Math.pow(w, 1.3) * 3 * sg;
    plot(p.x, p.y, lerp(210, 60, a) * v, lerp(240, 100, a) * v, 255 * v);                       // ion tail: straight, blue-white
    if (a < .2) { const k = v * .45 * (1 - a / .2); plot(p.x + nx, p.y + ny, 160 * k, 210 * k, 255 * k); plot(p.x - nx, p.y - ny, 160 * k, 210 * k, 255 * k); }
    const d = Math.pow(f, 1.5) * .45; plot(p.x + nx * cu, p.y + ny * cu, 255 * d, 160 * d, 80 * d);  // dust tail: curls away, warm
  }
  if (on) { // coma
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.hypot(dx, dy) / 4.5; if (d < 1) { const k = (1 - d) ** 2; plot(c.x + dx, c.y + dy, 170 * k, 225 * k, 255 * k); }
    }
    plot(c.x, c.y, 255, 255, 255);
  }
}
function drawShooters(dt) {
  if (!reduce && (shootT -= dt) < 0) {
    shootT = rnd(4, 11);
    const dir = Math.random() < .5 ? 1 : -1, ang = rnd(.35, .8), sp = Math.min(W, H) * rnd(1.8, 2.6);
    shooters.push({ x: rnd(.1, .9) * W, y: rnd(.02, .45) * H, vx: Math.cos(ang) * sp * dir, vy: Math.sin(ang) * sp, age: 0, life: rnd(.45, .8), len: rnd(14, 26) });
  }
  for (let n = shooters.length - 1; n >= 0; n--) {
    const s = shooters[n]; s.age += dt; s.x += s.vx * dt; s.y += s.vy * dt;
    if (s.age > s.life) { shooters.splice(n, 1); continue; }
    const fade = Math.sin(Math.PI * s.age / s.life), sp = Math.hypot(s.vx, s.vy), ux = s.vx / sp, uy = s.vy / sp;
    for (let k = 0; k < s.len; k++) { const a = (1 - k / s.len) ** 2 * fade; plot(s.x - ux * k, s.y - uy * k, 255 * a, 245 * a, 230 * a); }
  }
  for (let n = debris.length - 1; n >= 0; n--) { // sparks shed by the comet
    const d = debris[n]; d.age += dt; d.x += d.vx * dt; d.y += d.vy * dt;
    if (d.age > d.life) { debris.splice(n, 1); continue; }
    const v = (1 - d.age / d.life) * (.5 + .5 * Math.sin(d.age * 20 + d.ph)); plot(d.x, d.y, 200 * v, 230 * v, 255 * v);
  }
}

// ===== WebGL fish layer =====
const glc = document.createElement("canvas");
const renderer = new THREE.WebGLRenderer({ canvas: glc, alpha: true, antialias: false, preserveDrawingBuffer: true });
renderer.setClearColor(0x000000, 0); renderer.setPixelRatio(1);
const fc = document.createElement("canvas"), fctx = fc.getContext("2d", { willReadFrequently: true });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, .1, 100); camera.position.set(0, 0, CAMD);
const TIME = { value: 0 }, FOGCOL = { value: new THREE.Vector3(...FOG.map(v => v / 255)) };
const LIGHTU = { value: new THREE.Vector3(-.35, .8, .5).normalize() };
let SSAA = 2; // render fish at 2x and downsample: smooth fins inside the pixel grid (drops to 1 on slow devices)

const VS = `varying vec2 vUv; varying vec3 vN; varying vec3 vP;
void main(){ vUv=uv; vec4 mv=modelViewMatrix*vec4(position,1.); vP=mv.xyz; vN=normalize(normalMatrix*normal); gl_Position=projectionMatrix*mv; }`;
const NOISE = `float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+1.),f.x),f.y);}`;
const BODY_FS = `uniform vec3 cBase,cTail,cBack,cBelly,cRim,uFogCol,uLight; uniform float iri,metal,scl,uFog;
varying vec2 vUv; varying vec3 vN; varying vec3 vP; ${NOISE}
void main(){
  float u=vUv.x, ct=-cos(6.2832*vUv.y);
  vec3 col=mix(cBase,cTail,u);
  col=mix(col,cBack,smoothstep(.1,.9,ct)*.75);
  col=mix(col,cBelly,smoothstep(-.2,-.9,ct)*.8);
  vec3 N=normalize(vN), V=normalize(-vP), L=normalize(uLight), H=normalize(L+V);
  float dif=max(dot(N,L),0.)*.75+.3, sp=pow(max(dot(N,H),0.),36.), fr=pow(1.-max(dot(N,V),0.),2.5);
  float sc=1., ed=0., gl=0.;
  if(scl>0.){ vec2 p=vec2(u*scl, vUv.y*scl*2.4); p.y+=floor(p.x)*.5; vec2 c=floor(p); vec2 f=fract(p)-.5;
    float d=length(vec2(f.x+.3,f.y)); sc=.86+.28*smoothstep(.6,.1,d); ed=smoothstep(.42,.55,d)*smoothstep(.78,.55,d); gl=step(.88,h(c)); }
  col*=dif*sc*(1.-.35*ed);
  vec3 ir=.5+.5*cos(6.2832*(fr*.9+u*.35+vec3(0.,.33,.67)));
  col+=iri*ir*(fr*.7+sp*.6)*.7;
  col+=sp*metal*(1.+gl*3.)*mix(vec3(1.),cBase,.35);
  col+=fr*cRim*1.1;
  col=mix(col,uFogCol,uFog);
  gl_FragColor=vec4(col, 1.-fr*.8-uFog*.2);
}`;
const FIN_FS = `uniform vec3 c0,c1,c2,cs,uFogCol; uniform float sAmt,a0,a1,rays,frill,seed,uFog,uTime;
varying vec2 vUv; varying vec3 vN; varying vec3 vP; ${NOISE}
void main(){
  float q=vUv.x, s=vUv.y;
  vec3 col = s<.5 ? mix(c0,c1,s*2.) : mix(c1,c2,s*2.-1.);
  float st=n2(vec2(q*rays*.35+seed, s*1.5));
  col=mix(col, cs, smoothstep(.5,.8,st)*sAmt*smoothstep(.1,.6,s));
  float rq=q*rays*(1.+s*.6)+sin(s*5.+q*13.)*.2;
  float ray=pow(abs(sin(rq*3.14159)),6.);
  float a=mix(a0,a1,s)*(.55+.45*ray);
  float e=.86+.12*n2(vec2(q*frill+seed, uTime*.15));
  a*=1.-smoothstep(e-.14,e,s);
  a*=smoothstep(0.,.05,q)*smoothstep(1.,.95,q);
  vec3 N=normalize(vN), V=normalize(-vP);
  float fr=pow(1.-abs(dot(N,V)),2.);
  col*=.8+.35*ray; col+=fr*.25*c2;
  col=mix(col,uFogCol,uFog); a*=1.-uFog*.4;
  gl_FragColor=vec4(col,a);
}`;
const v3 = c => ({ value: new THREE.Vector3(...c) });
function bodyMat(c, fogU) {
  return new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: BODY_FS, transparent: true,
    uniforms: { cBase: v3(c.base), cTail: v3(c.tail), cBack: v3(c.back), cBelly: v3(c.belly), cRim: v3(c.rim),
      iri: { value: c.iri }, metal: { value: c.metal }, scl: { value: c.scale }, uFog: fogU, uFogCol: FOGCOL, uLight: LIGHTU } });
}

// ===== species =====
// body: profile exponents a/b, tail-stem thickness tmin, half-heights top/bot, half-width wid (units of body length)
// fins: tail (fan from tail stem), line (along back/belly), pair (left+right). Angles: 0 = straight back, + up.
const SPECIES = {
  betta: { wk: 7.2, we: 1.8, L: 1.0, a: .75, b: .6, tmin: .32, top: .15, bot: .15, wid: .095, hump: 0, eyeU: .1, eyeR: .032,
    col: { base: [.1, .2, .65], tail: [.2, .45, .95], back: [.05, .1, .4], belly: [.35, .55, .95], rim: [.3, .5, 1], iri: .8, metal: .7, scale: 26 },
    fins: [
      { kind: "tail", shape: "moon", h: .075, spread: 1.5, len: 1.62, amp: 0.320, trail: 0.45, nq: 30, ns: 22,
        look: { c0: [.15, .35, .95], c1: [.25, .5, 1], c2: [.5, .3, .95], cs: [1, .2, .3], sAmt: .85, a0: .9, a1: .55, rays: 28, frill: 14 } },
      { kind: "line", side: "top", u: [.42, .82], ang: [1.2, .35], len: [0.47, 1.08], amp: 0.160, trail: 0.50, nq: 16, ns: 18,
        look: { c0: [.15, .35, .9], c1: [.3, .55, 1], c2: [.55, .75, 1], cs: [1, .25, .35], sAmt: .5, a0: .85, a1: .5, rays: 14, frill: 10 } },
      { kind: "line", side: "bot", u: [.3, .95], ang: [-1.4, -.45], len: [0.41, 1.08], amp: 0.160, trail: 0.50, nq: 20, ns: 18,
        look: { c0: [.9, .12, .18], c1: [1, .25, .3], c2: [.3, .4, 1], cs: [.3, .4, 1], sAmt: .35, a0: .9, a1: .55, rays: 18, frill: 10 } },
      { kind: "pair", u: .33, ang: -1.3, len: 0.81, zs: .25, amp: 0.096, trail: 0.60, nq: 5, ns: 16,
        look: { c0: [.9, .15, .2], c1: [1, .3, .35], c2: [1, .6, .6], cs: [1, 1, 1], sAmt: 0, a0: .85, a1: .5, rays: 3, frill: 4 } },
      { kind: "pair", mid: 1, flap: 1, u: .24, ang: -.45, len: 0.23, zs: .8, amp: 0.048, trail: 0.40, nq: 8, ns: 8,
        look: { c0: [.5, .65, 1], c1: [.7, .8, 1], c2: [.9, .95, 1], cs: [1, 1, 1], sAmt: 0, a0: .35, a1: .15, rays: 8, frill: 6 } },
    ] },
  gold: { L: 1.0, a: .85, b: .55, tmin: .2, top: .25, bot: .25, wid: .16, hump: .25, eyeU: .13, eyeR: .04,
    col: { base: [1, .45, .1], tail: [1, .4, .08], back: [.9, .3, .05], belly: [1, .8, .45], rim: [1, .6, .3], iri: 0, metal: 1.1, scale: 18 },
    fins: [
      { kind: "tail", shape: "fork", twin: 1, h: .06, spread: .8, droop: -.15, len: 1.62, amp: 0.352, trail: 0.65, nq: 26, ns: 22,
        look: { c0: [1, .42, .08], c1: [1, .6, .22], c2: [1, .93, .85], cs: [1, 1, .95], sAmt: .35, a0: .9, a1: .35, rays: 22, frill: 10 } },
      { kind: "line", side: "top", u: [.26, .6], ang: [1.5, .55], len: [0.74, 0.27], amp: 0.128, trail: 0.45, nq: 14, ns: 16,
        look: { c0: [1, .42, .08], c1: [1, .55, .2], c2: [1, .9, .8], cs: [1, 1, .95], sAmt: .25, a0: .85, a1: .4, rays: 12, frill: 8 } },
      { kind: "line", side: "bot", pair: 1, u: [.66, .82], ang: [-1.1, -.6], len: [0.47, 0.34], amp: 0.128, trail: 0.50, nq: 8, ns: 12,
        look: { c0: [1, .45, .1], c1: [1, .62, .3], c2: [1, .93, .85], cs: [1, 1, 1], sAmt: 0, a0: .75, a1: .3, rays: 8, frill: 6 } },
      { kind: "pair", u: .42, ang: -1.2, len: 0.43, zs: .3, amp: 0.080, trail: 0.55, nq: 6, ns: 12,
        look: { c0: [1, .45, .1], c1: [1, .65, .35], c2: [1, .93, .85], cs: [1, 1, 1], sAmt: 0, a0: .75, a1: .3, rays: 6, frill: 6 } },
      { kind: "pair", mid: 1, flap: 1, u: .27, ang: -.55, len: 0.35, zs: .7, amp: 0.064, trail: 0.40, nq: 8, ns: 10,
        look: { c0: [1, .5, .15], c1: [1, .7, .4], c2: [1, .95, .9], cs: [1, 1, 1], sAmt: 0, a0: .6, a1: .25, rays: 8, frill: 6 } },
    ] },
  oranda: { L: .95, a: .95, b: .5, tmin: .18, top: .26, bot: .3, wid: .2, hump: 0, eyeU: .15, eyeR: .04, wen: 1,
    col: { base: [1, .95, .96], tail: [1, .9, .92], back: [1, .98, .99], belly: [1, .92, .94], rim: [1, .7, .8], iri: .15, metal: .6, scale: 16 },
    fins: [
      { kind: "tail", shape: "veil", twin: 1, h: .06, spread: 1.05, droop: -.3, len: 2.29, amp: 0.352, trail: 0.55, nq: 28, ns: 26,
        look: { c0: [1, .9, .92], c1: [1, .82, .88], c2: [1, .98, .99], cs: [1, .55, .7], sAmt: .3, a0: .6, a1: .18, rays: 26, frill: 16 } },
      { kind: "line", side: "top", u: [.3, .64], ang: [1.35, .45], len: [0.81, 0.47], amp: 0.160, trail: 0.50, nq: 14, ns: 18,
        look: { c0: [1, .85, .88], c1: [1, .72, .82], c2: [1, .97, .98], cs: [1, .5, .65], sAmt: .35, a0: .75, a1: .3, rays: 12, frill: 10 } },
      { kind: "line", side: "bot", pair: 1, u: [.62, .82], ang: [-1, -.5], len: [0.74, 0.54], amp: 0.160, trail: 0.50, nq: 8, ns: 14,
        look: { c0: [1, .85, .88], c1: [1, .74, .84], c2: [1, .97, .98], cs: [1, 1, 1], sAmt: 0, a0: .7, a1: .25, rays: 8, frill: 8 } },
      { kind: "pair", u: .45, ang: -1.1, len: 0.68, zs: .35, amp: 0.128, trail: 0.55, nq: 6, ns: 14,
        look: { c0: [1, .85, .88], c1: [1, .75, .85], c2: [1, .97, .98], cs: [1, 1, 1], sAmt: 0, a0: .7, a1: .25, rays: 6, frill: 8 } },
      { kind: "pair", mid: 1, flap: 1, u: .3, ang: -.55, len: 0.61, zs: .9, amp: 0.096, trail: 0.50, nq: 10, ns: 14,
        look: { c0: [1, .86, .9], c1: [1, .78, .86], c2: [1, .97, .98], cs: [1, 1, 1], sAmt: 0, a0: .65, a1: .2, rays: 10, frill: 8 } },
    ] },
};
const shape = (S, u) => (1 - S.tmin) * Math.pow(Math.sin(Math.PI * Math.pow(u, S.a)), S.b) + S.tmin * u;
const topOf = (S, u) => S.top * shape(S, u) * (1 + S.hump * Math.exp(-(((u - .32) / .14) ** 2)));
const botOf = (S, u) => S.bot * shape(S, u);
const widOf = (S, u) => S.wid * shape(S, u);
// spine wave travelling head -> tail: near-rigid front third (tiny head counter-yaw), amplitude
// growing steeply to the peduncle, scaled by beat strength; turning curves the body into the arc (follows the head on a string).
// wk = wave number (higher = more of the body undulates), we = envelope steepness.
const bz = (f, u) => Math.sin(f.ph - u * (f.sp.wk || 5.65)) * (.012 + .13 * Math.pow(u, f.sp.we || 2.4)) * (.25 + .75 * f.beat)
  - (f.bend || 0) * Math.pow(u, 1.6);

function bodyGeometry(S) {
  const NU = 56, NT = 44, pos = [], uv = [], idx = [], us = [];
  for (let i = 0; i < NU; i++) {
    const u = i / (NU - 1), t = topOf(S, u), b = botOf(S, u), w = widOf(S, u);
    for (let j = 0; j <= NT; j++) {
      const th = Math.PI + j / NT * Math.PI * 2, c = Math.cos(th);
      pos.push(.5 - u, c * (c > 0 ? t : b), Math.sin(th) * w); uv.push(u, j / NT); us.push(u);
    }
  }
  for (let i = 0; i < NU - 1; i++) for (let j = 0; j < NT; j++) {
    const a = i * (NT + 1) + j, b = a + NT + 1; idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  g.userData = { base: Float32Array.from(pos), us: Float32Array.from(us) };
  return g;
}
function gridGeometry(NQ, NS) {
  const uv = [], idx = [];
  for (let i = 0; i < NQ; i++) for (let j = 0; j < NS; j++) uv.push(i / (NQ - 1), j / (NS - 1));
  for (let i = 0; i < NQ - 1; i++) for (let j = 0; j < NS - 1; j++) { const a = i * NS + j, b = a + NS; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(NQ * NS * 3), 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  return g;
}
function wenGeometry() { // raspberry-like hood
  const g = new THREE.SphereGeometry(1, 40, 28), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + .12 * (.5 + .5 * Math.sin(11 * x + 3) * Math.sin(11 * y) * Math.sin(11 * z + 1)) + .04 * Math.sin(23 * x + 17 * z);
    p.setXYZ(i, x * k, y * k, z * k);
  }
  g.computeVertexNormals(); return g;
}

// fin root for parameter q along its base: position, base angle, length, lateral spread rate
function rootOf(f, sp, q, side) {
  const S = f.sp;
  if (sp.kind === "tail") {
    const v = q * 2 - 1, av = Math.abs(v);
    const r = sp.shape === "fork" ? .6 + .4 * Math.pow(av, 1.2) : sp.shape === "veil" ? .85 + .15 * av + .06 * Math.sin(v * 9 + f.ph2) : .96 + .04 * Math.cos(v * 2);
    const b1 = bz(f, 1), slope = (b1 - bz(f, .92)) / .08;
    return [-.5, v * sp.h, b1 + side * .02, v * sp.spread + (sp.droop || 0), sp.len * r, slope * .5 + side * .32];
  }
  if (sp.kind === "line") {
    const u = lerp(sp.u[0], sp.u[1], q), env = Math.pow(Math.sin(Math.PI * (q * .9 + .05)), .5);
    const y = sp.side === "top" ? topOf(S, u) * .95 : -botOf(S, u) * .95;
    return [.5 - u, y, bz(f, u) + side * widOf(S, u) * .3, lerp(sp.ang[0], sp.ang[1], q), lerp(sp.len[0], sp.len[1], q) * env, side * .22];
  }
  const u = sp.u - q * .05;
  if (sp.flap) { // pectorals: figure-eight sculling when slow, flared out like air brakes when turning/braking
    const a = f.ph3 + side * .7, idle = f.idle;
    return [.5 - u, -botOf(S, u) * .3 + Math.sin(2 * a) * .015 * idle, side * widOf(S, u) * .9 + bz(f, u),
      sp.ang + (q - .5) * .5 + Math.sin(2 * a) * .3 * idle - f.flare * .5, sp.len * (.45 + .55 * Math.sin(Math.PI * q)),
      side * sp.zs * (.45 + Math.sin(a) * (.2 + .45 * idle) + f.flare * 1.2)];
  }
  return [.5 - u, -botOf(S, u) * (sp.mid ? .3 : .85), side * widOf(S, u) * (sp.mid ? .9 : .45) + bz(f, u),
    sp.ang + (q - .5) * .5, sp.len * (.45 + .55 * Math.sin(Math.PI * q)), side * sp.zs];
}
// zero-stiffness fins: the sheet streams fully back along the flow, sags when the fish is slow, and every
// point chases its target with a lag that grows toward the tip (inertia), so motion rolls out root -> tip
// like silk in water. Waves are slow and long.
function updateFin(f, fin) {
  const { sp, side, NQ, NS } = fin, pos = fin.geo.attributes.position.array;
  const drag = clamp(f.yawRate * .45, -.8, .8), sag = .18 * (1 - .7 * Math.min(1, f.speed)), dt = f.dt || .016;
  const wk = f.sp.wk || 5.65, wa = sp.kind === "tail" ? .32 * (.35 + .65 * f.beat) : .13;
  const K = fin.K || (fin.K = new Float32Array(NS));
  const P14 = fin.P14 || (fin.P14 = Float32Array.from({ length: NS }, (_, j) => Math.pow(j / (NS - 1), 1.4)));
  const P13 = fin.P13 || (fin.P13 = Float32Array.from({ length: NS }, (_, j) => Math.pow(j / (NS - 1), 1.3)));
  for (let j = 0; j < NS; j++) K[j] = fin.init ? 1 - Math.pow(1 - lerp(.9, .006, Math.pow(j / (NS - 1), .4)), dt * 60) : 1;
  for (let i = 0; i < NQ; i++) {
    const q = i / (NQ - 1), [rx, ry, rz, ang, len, zs] = rootOf(f, sp, q, side);
    let x = rx, y = ry; const ds = len / (NS - 1);
    // caudal continues the spine wave with extra lag, outer rays later than the centre (cupping);
    // dorsal/anal echo the spine wave with a delay
    const wph = sp.kind === "tail" ? f.ph - wk - 1.1 - Math.abs(q * 2 - 1) * 1.2
      : sp.kind === "line" ? f.ph - wk * lerp(sp.u[0], sp.u[1], q) - .9 : f.ph * .9;
    for (let j = 0; j < NS; j++) {
      const s = j / (NS - 1);
      if (j > 0) {
        const a = lerp(ang, 0, Math.min(1, (sp.trail + .6) * P14[j])) + Math.sin(f.ph2 - s * 2 + q * 3) * .35 * s + Math.sin(f.ph2 * .43 - s * 3.1 + q * 5) * .18 * s * s;
        x -= Math.cos(a) * ds; y += Math.sin(a) * ds;
      }
      const sl = s * len, k = (i * NS + j) * 3;
      const tx = x, ty = y + Math.sin(f.ph2 * .7 - s * 2.2 - q * 2) * .12 * s + Math.sin(f.ph2 * 1.7 - s * 5 + q * 7) * .05 * s * s * len - sag * s * s * len;
      const tz = rz + zs * sl + Math.sin(f.ph2 - s * 2.2 - q * 2) * sp.amp * 2.6 * P14[j]
        + Math.sin(wph - s * 3.5) * wa * P13[j] + drag * sl * s
        + (Math.sin(f.ph2 * .55 - s * 4 + q * 6.3) * .6 + Math.sin(f.ph2 * 1.3 - s * 7 - q * 4) * .3) * sp.amp * 1.8 * s * s * len; // fabric ripple: two crossing waves billow the sheet
      const kk = K[j];
      pos[k] += (tx - pos[k]) * kk; pos[k + 1] += (ty - pos[k + 1]) * kk; pos[k + 2] += (tz - pos[k + 2]) * kk;
    }
  }
  fin.init = 1;
  fin.geo.attributes.position.needsUpdate = true; fin.geo.computeVertexNormals();
}

const ROSTER = ["betta", "gold", "oranda", "gold"];
function makeFish(id) {
  const S = SPECIES[ROSTER[id % ROSTER.length]], fogU = { value: 0 }, group = new THREE.Group();
  const body = new THREE.Mesh(bodyGeometry(S), bodyMat(S.col, fogU)); body.frustumCulled = false; group.add(body);
  const eyeMat = bodyMat({ base: [.02, .02, .05], tail: [.02, .02, .05], back: [.05, .04, .02], belly: [.02, .02, .05], rim: [.4, .3, .1], iri: 0, metal: 2, scale: 0 }, fogU);
  const eu = S.eyeU, eyes = [];
  for (const s of [1, -1]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(S.eyeR, 14, 10), eyeMat);
    e.position.set(.5 - eu, topOf(S, eu) * .25, s * widOf(S, eu) * .82); e.userData.z = e.position.z; group.add(e); eyes.push(e);
  }
  let wen = null;
  if (S.wen) {
    wen = new THREE.Mesh(wenGeometry(), bodyMat({ base: [.9, .15, .1], tail: [.9, .15, .1], back: [.95, .28, .12], belly: [.85, .1, .1], rim: [1, .4, .3], iri: 0, metal: .35, scale: 0 }, fogU));
    wen.position.set(.31, topOf(S, .2) * .72, 0); wen.scale.set(.19, .15, widOf(S, .2) * 1.08); group.add(wen);
  }
  const fins = [];
  S.fins.forEach((sp, n) => {
    const sides = sp.kind === "pair" ? [1, -1] : (sp.twin || sp.pair) ? [-1, 1] : [0];
    for (const side of sides) {
      const geo = gridGeometry(sp.nq, sp.ns), L = sp.look;
      const mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FIN_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { c0: v3(L.c0), c1: v3(L.c1), c2: v3(L.c2), cs: v3(L.cs), sAmt: { value: L.sAmt }, a0: { value: L.a0 }, a1: { value: L.a1 },
          rays: { value: L.rays }, frill: { value: L.frill }, seed: { value: n * 7.3 + side * 3.1 + id * 11 }, uFog: fogU, uTime: TIME, uFogCol: FOGCOL } });
      const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = 1; group.add(m);
      fins.push({ sp, side, NQ: sp.nq, NS: sp.ns, geo });
    }
  });
  scene.add(group);
  return { id, sp: S, group, body, fins, fogU, eyes, wen,
    ph3: rnd(0, 6), gph: rnd(0, 6), bob: rnd(0, 6), beat: 1, mode: 1, mt: rnd(0, 1), flare: 0, idle: 0,
    x: rnd(-TW, TW) * .8, y: rnd(-TH, TH) * .8, z: rnd(-DEPTH, DEPTH) * .8, vx: rnd(-1, 1), vy: 0, vz: rnd(-1, 1),
    L: S.L * rnd(.95, 1.1), max: rnd(.5, .75), ph: rnd(0, 6), ph2: rnd(0, 6), speed: .5, pitch: 0,
    tx: 0, ty: 0, tz: 0, tt: 0, yaw: 0, yawRate: 0, roll: 0, lured: false };
}

const _f = new THREE.Vector3(), _u = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4(), UP = new THREE.Vector3(0, 1, 0);
function pose(f) {
  // sim space: z points away from the camera; three.js: z points toward it
  const p = clamp(f.pitch, -.6, .6), cp = Math.cos(p);
  _f.set(cp * Math.cos(f.yaw), Math.sin(p), -cp * Math.sin(f.yaw));
  _s.crossVectors(_f, UP).normalize(); _u.crossVectors(_s, _f);
  _m.makeBasis(_f, _u, _s);
  f.group.quaternion.setFromRotationMatrix(_m); f.group.rotateX(f.roll);
  f.group.position.set(f.x, f.y, -f.z); f.group.scale.setScalar(f.L);
  f.fogU.value = clamp((f.z + DEPTH) / (2 * DEPTH), 0, 1) * .55;
  const g = f.body.geometry, { base, us } = g.userData, p3 = g.attributes.position.array;
  // operculum pulses just behind the eye; mouth parts on the same breathing rhythm
  const gill = .06 * Math.max(0, Math.sin(f.gph)), mouth = .008 * (.5 + .5 * Math.sin(f.gph + 1.2)), gu = f.sp.eyeU + .1;
  let lu = -1, gb = 1, sw = 0, mo = 0;
  for (let i = 0; i < us.length; i++) {
    const u = us[i], k = i * 3;
    if (u !== lu) { lu = u; gb = 1 + gill * Math.exp(-(((u - gu) / .035) ** 2)); sw = bz(f, u); mo = u < .05 ? mouth * (1 - u / .05) : 0; } // once per ring
    p3[k + 1] = base[k + 1] * gb + Math.sign(base[k + 1]) * mo;
    p3[k + 2] = base[k + 2] * gb + sw;
  }
  // eyes and wen ride the head sway
  const hz = bz(f, f.sp.eyeU); for (const e of f.eyes) e.position.z = e.userData.z + hz;
  if (f.wen) f.wen.position.z = bz(f, .2);
  g.attributes.position.needsUpdate = true; g.computeVertexNormals();
  for (const fin of f.fins) updateFin(f, fin);
}

// ===== motion (3D steering in a tank) =====
const inKeep = (x, y, m = 0) => keep && x < keep.r + m && y < keep.t + m;
function update(f, dt) {
  let tx, ty, tz;
  const now = performance.now(), lured = !f.hold && (ptr.on || (ptr.hover && now - ptr.hover < 2500));
  if (f.lured && !lured) { f.tt = 0; f.mode = 0; f.mt = rnd(1.5, 3); } // finger lifted: glide off, resume roaming
  f.lured = lured;
  if (f.hold) { tx = f.hold.x; ty = f.hold.y; tz = 1.5; f.mode = 0; f.mt = 1; f.flare = 1; } // tapped: hover in place, facing out
  else if (lured) { // gather round the finger, each on its own slow orbit (separation keeps them apart)
    const a = f.id * 2.1 + now * .0003;
    tx = clamp(ptr.x + Math.cos(a) * 1.1, 1 - TW, TW - 1); ty = clamp(ptr.y + Math.sin(a) * .6, 1 - TH, TH - 1); tz = Math.sin(a * .7) * .8;
    if (inKeep(tx, ty, .8)) ty = keep.t + .8;
    f.mode = 1; f.mt = Math.max(f.mt, .5);
  } else {
    if ((f.tt -= dt) < 0 || Math.hypot(f.tx - f.x, f.ty - f.y, f.tz - f.z) < 1) {
      f.tx = rnd(-TW, TW) * .8; f.ty = lerp(wy0, TH * .8, Math.random()); f.tz = rnd(-DEPTH, DEPTH) * .9; f.tt = rnd(5, 10);
      for (let i = 0; i < 12 && inKeep(f.tx, f.ty, 1); i++) { f.tx = rnd(-TW, TW) * .8; f.ty = lerp(wy0, TH * .8, Math.random()); }
    }
    tx = f.tx; ty = f.ty; tz = f.tz;
  }
  // burst-and-coast: 2–3 strong tail beats (~0.5 s each), then a decelerating glide
  if ((f.mt -= dt) < 0) { f.mode ^= 1; f.mt = f.mode ? rnd(2, 3) * .9 : rnd(1.5, 3); }
  f.beat = lerp(f.beat, f.mode ? 1 : .15, 1 - Math.pow(.02, dt));
  let dx = tx - f.x, dy = (ty - f.y) * (lured ? 1 : .6), dz = tz - f.z; // tall phone screens: climb/dive freely when called
  const dl = Math.hypot(dx, dy, dz) || 1, want = f.max * (f.mode ? (lured ? 1.6 : 1.1) : .5) * (.45 + .55 * Math.min(1, dl / 2)), gain = f.mode ? 1.4 : .35;
  let ax = (dx / dl * want - f.vx) * gain, ay = (dy / dl * want - f.vy) * gain, az = (dz / dl * want - f.vz) * gain;
  let sx = ax, sz = az; // what the seek wanted, before we stop it from braking: this still decides which way to turn
  { const hx = Math.cos(f.yaw), hz2 = Math.sin(f.yaw), fw = ax * hx + az * hz2;
    if (fw < 0) { ax -= fw * hx; az -= fw * hz2; } } // a target behind us never makes the fish brake: it keeps swimming forward and arcs round
  ay += Math.sin(f.bob += dt * .8) * .12 * (1 - f.beat); // buoyancy drift while gliding
  const fx = ax, fz = az, m = lured ? 1 : 2.4, k = 4; // fx/fz: seek accel after the no-braking filter; walls, name block and neighbours add on top
  const ps = CAMD / (CAMD + f.z), BX = TW / ps, BY = TH / ps; // tank edge at this fish's depth, so it never drifts off screen
  if (f.x > BX - m) ax -= (f.x - BX + m) * k; if (f.x < -BX + m) ax += (-BX + m - f.x) * k;
  if (f.y > BY - m) ay -= (f.y - BY + m) * k; if (f.y < -BY + m) ay += (-BY + m - f.y) * k;
  if (f.z > DEPTH - m) az -= (f.z - DEPTH + m) * k; if (f.z < -DEPTH + m) az += (-DEPTH + m - f.z) * k;
  if (!f.hold && inKeep(f.x, f.y, 1.4)) { // steer clear of the name block: up and out, harder the deeper in
    const pr = keep.r + 1.4 - f.x, pt = keep.t + 1.4 - f.y;
    if (pt <= pr) ay += Math.min(pt, 2.5) * 5; else ax += Math.min(pr, 2.5) * 5;
    if (f.x < keep.r && f.y < keep.t) f.y += Math.min(pt, 1) * 4 * dt; // already inside: slide out so it's never stuck underneath
  }
  for (const o of fish) if (o !== f) {
    const ox = f.x - o.x, oy = f.y - o.y, oz = (f.z - o.z) * .08, d = Math.hypot(ox, oy, oz); // depth barely counts: fish never stack on screen
    if (d < 3.6 && d > 0) { const s = (3.6 - d) * 1.5 / d; ax += ox * s; ay += oy * s; az += oz * s; }
    const minD = (f.L + o.L) * 1.35, dp = Math.hypot(ox, oy) || .01; // screen-plane gap: one fish must never hide behind another, whatever its depth
    if (dp < minD) { const c = (minD - dp) / dp * .5; f.x += ox * c; f.y += oy * c; }
  }
  sx += ax - fx; sz += az - fz; // those push the wanted heading too, so fish swing away from walls instead of stalling
  const al = Math.hypot(ax, ay, az), amax = 1.2;
  if (al > amax) { ax *= amax / al; ay *= amax / al; az *= amax / al; }
  f.vx += ax * dt; f.vy += ay * dt; f.vz += az * dt;
  let sp = Math.hypot(f.vx, f.vy, f.vz);
  const lim = clamp(sp, f.max * .45, f.max * (lured ? 1.65 : 1.35));
  f.vx *= lim / sp; f.vy *= lim / sp; f.vz *= lim / sp; sp = lim;
  // a fish goes where its head points: steering only sets a wanted heading, the head turns toward it
  // with limited, eased angular speed (wider, slower arcs when gliding), and velocity follows the head
  let dyaw = Math.atan2(f.vz + sz, f.vx + sx) - f.yaw; // heading wanted ~1 s ahead
  dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw)); // shortest way round
  const maxT = .14 + .2 * f.beat + (lured ? .5 : 0); // rad/s: ~8°/s gliding, ~20°/s mid-burst, quicker when called
  f.yawRate = lerp(f.yawRate, clamp(dyaw * .6, -maxT, maxT), 1 - Math.pow(.5, dt));
  f.turn = lerp(f.turn || 0, dyaw, 1 - Math.pow(.1, dt)); // how sharp the turn being made is
  // body curve eases in/out over ~3 s (max .3/s) so the bend never snaps; deeper for sharper turns
  const bt = clamp(.5 * f.yawRate / Math.max(f.speed * f.max, .3) + .3 * f.turn, -.85, .85);
  f.bend = (f.bend || 0) + clamp((bt - (f.bend || 0)) * 1.5 * dt, -.3 * dt, .3 * dt);
  f.yaw += f.yawRate * dt;
  let hz = Math.hypot(f.vx, f.vz);
  f.vx = Math.cos(f.yaw) * hz; f.vz = Math.sin(f.yaw) * hz;
  const vyMax = hz * (lured ? 1.2 : .6); if (Math.abs(f.vy) > vyMax) f.vy = Math.sign(f.vy) * vyMax;
  const pMax = (lured ? .4 : .12) * dt; f.pitch += clamp((Math.atan2(f.vy, hz) - f.pitch) * .5 * dt, -pMax, pMax);
  // can't turn sharply, so brake (pectorals flared) when the path ahead runs into a wall
  const la = lured ? 1 : 2.5, lx = f.x + f.vx * la, ly = f.y + f.vy * la, lz = f.z + f.vz * la;
  if (!lured && !f.entering && (Math.abs(lx) > (TW - .3) * (CAMD + lz) / CAMD || Math.abs(ly) > (TH - .3) * (CAMD + lz) / CAMD || Math.abs(lz) > DEPTH)) {
    const b = Math.pow(.55, dt); if (sp * b > f.max * .35) { f.vx *= b; f.vy *= b; f.vz *= b; } f.flare = 1;
  }
  f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
  { const q = CAMD / (CAMD + f.z), bx = (TW - .5) / q, by = (TH - .6) / q; // hard stop: the whole fish stays in view
    if (f.entering) { if (Math.abs(f.x) < bx * .85) f.entering = 0; } else
    if (Math.abs(f.x) > bx) { f.x = Math.sign(f.x) * bx; f.vx *= .5; } if (Math.abs(f.y) > by) { f.y = Math.sign(f.y) * by; f.vy *= .5; } }
  f.roll = lerp(f.roll, clamp(f.yawRate * .3, -.5, .5), .06); // bank into turns
  f.ph += dt * (1 + 6 * f.beat); f.ph2 += dt * (.7 + sp * .5); f.dt = dt; f.speed = sp / f.max;
  f.idle = clamp(1 - f.speed, 0, 1); f.ph3 += dt * (3 + 2 * f.idle); f.gph += dt * (2.2 + 1.5 * f.beat);
  f.flare = lerp(f.flare, clamp(Math.abs(f.yawRate) * .5 + (f.mode ? 0 : Math.max(0, f.speed - .4)), 0, 1), .1);
}

// ===== input: a finger (or held/hovering mouse) calls the fish; lifting it lets them go =====
const ptr = { x: 0, y: 0, on: false, hover: 0 };
const toWorld = (cx, cy) => [(cx / PX - W / 2) / UNIT, -(cy / PX - H / 2) / UNIT];
const setPtr = e => { [ptr.x, ptr.y] = toWorld(e.clientX, e.clientY); };
addEventListener("pointerdown", e => { if (!e.target.closest("a,button,[data-ui]") && !api.onDown?.(e)) { ptr.on = true; setPtr(e); } });
addEventListener("pointermove", e => { if (ptr.on) setPtr(e); else if (e.pointerType === "mouse") { setPtr(e); ptr.hover = performance.now(); } });
const release = () => { ptr.on = false; ptr.hover = 0; };
addEventListener("pointerup", release); addEventListener("pointercancel", release);
addEventListener("pointerout", e => { if (!e.relatedTarget) release(); });
addEventListener("blur", release);

// separable box blur on interleaved RGB floats (src -> src, via tmp), W x H
function blur(src, dst, R, W, H) {
  const n = 2 * R + 1;
  for (let y = 0; y < H; y++) {
    let r = 0, g = 0, b = 0; const row = y * W;
    for (let x = -R; x <= R; x++) { const j = (row + clamp(x, 0, W - 1)) * 3; r += src[j]; g += src[j + 1]; b += src[j + 2]; }
    for (let x = 0; x < W; x++) {
      const o = (row + x) * 3; dst[o] = r / n; dst[o + 1] = g / n; dst[o + 2] = b / n;
      const a = (row + clamp(x - R, 0, W - 1)) * 3, c = (row + clamp(x + R + 1, 0, W - 1)) * 3;
      r += src[c] - src[a]; g += src[c + 1] - src[a + 1]; b += src[c + 2] - src[a + 2];
    }
  }
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let y = -R; y <= R; y++) { const j = (clamp(y, 0, H - 1) * W + x) * 3; r += dst[j]; g += dst[j + 1]; b += dst[j + 2]; }
    for (let y = 0; y < H; y++) {
      const o = (y * W + x) * 3; src[o] = r / n; src[o + 1] = g / n; src[o + 2] = b / n;
      const a = (clamp(y - R, 0, H - 1) * W + x) * 3, c = (clamp(y + R + 1, 0, H - 1) * W + x) * 3;
      r += dst[c] - dst[a]; g += dst[c + 1] - dst[a + 1]; b += dst[c + 2] - dst[a + 2];
    }
  }
}

function build() {
  // ~1/6 finer than 2/3 css px, snapped to whole device pixels so every tank pixel is the same size on screen
  const dpr = devicePixelRatio || 1;
  PX = Math.max(1, Math.round((innerWidth < 700 ? 2 : 3) * dpr * .84)) / dpr + (qual === 0 ? 1 : 0); // lowest quality: chunkier pixels
  W = Math.max(64, Math.ceil(innerWidth / PX)); H = Math.max(64, Math.ceil(innerHeight / PX));
  cv.width = fc.width = W; cv.height = fc.height = H;
  UNIT = Math.min(W, H) / 6.5;
  TW = W / 2 / UNIT - .6; TH = H / 2 / UNIT - .5;
  img = ctx.createImageData(W, H); buf = img.data;
  GW = Math.ceil(W / 2); GH = Math.ceil(H / 2);
  ghosts = Array.from({ length: GHOSTS }, () => new Float32Array(GW * GH * 3)); gsum = new Float32Array(GW * GH * 3); gi = 0;
  bl = new Float32Array(GW * GH * 3); sb = new Float32Array(GW * GH * 3); tmp = new Float32Array(GW * GH * 3);
  bakeSky();
  flares = Array.from({ length: clamp(Math.round(W * H / 9000), 5, 14) }, () => ({
    x: rnd(0, W) | 0, y: rnd(0, H * .8) | 0, len: rnd(3, 14) | 0, sp: rnd(.6, 2), ph: rnd(0, 6),
    c: [[255, 255, 255], [150, 230, 240], [255, 170, 90]][Math.random() * 3 | 0] }));
  renderer.setSize(W * SSAA, H * SSAA, false);
  // open water above the card (tall phones): roam there; otherwise use the whole tank
  const rv = document.querySelector("[data-reserve]"), top = rv ? -(rv.getBoundingClientRect().top / PX - H / 2) / UNIT : -TH;
  const kr = document.querySelector(".credits")?.getBoundingClientRect(); // name block, bottom-left
  keep = kr ? { r: (kr.right / PX - W / 2) / UNIT + .6, t: -(kr.top / PX - H / 2) / UNIT + .4 + 56 / PX / UNIT } : null; // + room for the label hanging under the fish
  wy0 = TH - top > 3.5 ? top - 1 : -TH * .75;
  camera.aspect = W / H; camera.fov = 2 * Math.atan(H / 2 / UNIT / CAMD) * 180 / Math.PI; camera.updateProjectionMatrix();
  if (!fish.length) fish = Array.from({ length: 3 }, (_, i) => makeFish(i)); // one betta, one goldfish, one oranda
}

// ===== loop =====
// <=60 fps (<=30 with reduced motion) so 90/120 Hz phones don't burn extra battery; stops while hidden;
// steps quality down (fish supersampling, then pixel size) if a frame's work stays over ~12 ms.
// afterimage: a few stepped snapshots of the fish light (half-res), summed back in fading behind the fish
const GHOSTS = 7, GAP = .1; let ghosts = [], gsum = null, gi = 0, gt = 0;
// ===== intro: "big bang hatch" =====
// a blinking pixel swells into a glowing egg, cracks in a flash, the three fish shoot out of it and the
// sky blooms outward behind them. Full length on the first visit, a quick cut after that; tap/key skips;
// reduced motion skips it entirely.
const seen = (() => { try { return localStorage.getItem("hatched"); } catch { return 1; } })();
const IN = reduce || location.search.includes("nointro") ? 0 : seen ? 2.2 : 1; // playback speed: 0 = off, repeat visits play 2.2x faster
let it = IN ? 0 : 99, launched = !IN; // intro clock (s, full-length units)
const CRACK = 3.4, SWIM = CRACK + 1.9, END = SWIM + 2.4; // egg cracks -> sky settles -> fish swim in
const JOLTS = [.3, .5, .66, .78, .87, .93, .97]; // egg phase moments where it wiggles and the crack grows a step
if (IN) { document.documentElement.classList.add("intro"); try { localStorage.setItem("hatched", 1); } catch {} }
const skip = () => { if (it < END) it = Math.max(it, CRACK - .01); }; // jump to the crack, never past the launch
addEventListener("pointerdown", skip, { capture: true }); addEventListener("keydown", skip);
function launch() { // fish enter from offscreen, alternating sides, heading inward
  launched = true;
  fish.forEach((f, n) => {
    const side = n % 2 ? 1 : -1, q = CAMD / (CAMD + 0);
    f.x = side * (TW / q + 1.1 + n * .35); f.y = [TH * .35, -TH * .05, TH * .1][n]; f.z = 0;
    f.vx = -side * f.max * 1.3; f.vy = 0; f.vz = 0; f.yaw = side > 0 ? Math.PI : 0; f.speed = 1;
    f.tx = -side * TW * .25; f.ty = f.y; f.tz = 0; f.tt = 4; f.entering = 1;
    for (const fin of f.fins) fin.init = 0;
  });
}
// how much of the scene is visible at intro time t: 0 before the crack, then a disc growing from the centre
function introMask(t) {
  if (t >= END) return;
  const cx = W / 2, cy = H / 2, D = Math.hypot(cx, cy) + 12;
  const R = t < CRACK ? -1 : D * ss(0, 1, (t - CRACK) / 1.5) ** .8;
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const d = Math.hypot(x - cx, y - cy), k = R < 0 ? 0 : clamp((R - d) / 10, 0, 1);
    if (k < 1) { buf[i] *= k; buf[i + 1] *= k; buf[i + 2] *= k; }
  }
}
// crisp pixel layer on top of everything: cursor, egg, flash, shock ring
function introTop(t) {
  if (t >= END) return;
  const cx = W / 2 | 0, cy = H / 2 | 0, u = Math.max(1, Math.round(3 / PX * 2));
  if (t < .65) { // blinking cursor pixel
    if ((t * 3.2 | 0) % 2 === 0) for (let y = 0; y < u; y++) for (let x = 0; x < u; x++) setPx(cx + x, cy + y, 255, 236, 200);
    return;
  }
  if (t < CRACK) { // egg swells and pulses faster as it nears the crack; hairline cracks spread over its shell
    const k = (t - .65) / (CRACK - .65); let jolt = 0, steps = 0;
    for (const j of JOLTS) if (k >= j) { steps++; jolt = Math.max(jolt, Math.exp(-(k - j) * (CRACK - .65) * 7)); } // decaying shake after each jolt
    const r = 5 + 13 * Math.min(1, k * 1.6) ** .7 + jolt * 1.2, rx = r * .82;
    const sh = jolt * Math.sin(t * 38) * (.25 + .2 * steps / JOLTS.length), ox = Math.round(jolt * Math.sin(t * 31) * 2); // tilt (shear) + sideways hop
    for (let y = -r - 14 | 0; y <= r + 14; y++) for (let xx = -r - 14 | 0; xx <= r + 14; xx++) {
      const x = xx - y * sh, d = Math.hypot(x / rx, y / r);
      if (d < 1) { const l = (1 - d * .35) * (1 + jolt * .15); setPx(cx + xx + ox, cy + y, 255 * l, (225 + 20 * k) * l, (170 + 70 * k) * l); }
      else { const g = Math.max(0, 1 - (d - 1) * 3.2) * (.35 + .5 * k + jolt * .6), b = BAYER[((y & 3) * 4 + (x & 3))] / 32 + .5; if (g * b > .3) addPx(cx + xx + ox, cy + y, 255 * g, 150 * g, 70 * g); }
    }
    for (let c = 0; c < Math.min(3, steps); c++) { // cracks: each jolt adds a crack or lengthens them
      let x = 0, y = -r * .2, a = c * 2.1 + .4; const n = Math.max(0, steps - c) / JOLTS.length * r * 1.6;
      for (let s = 0; s < n; s++) { a += Math.sin(s * 1.7 + c * 5) * .9; x += Math.cos(a); y += Math.sin(a); if (Math.hypot(x / rx, y / r) < .97) { const py = Math.round(y); setPx(cx + Math.round(x + py * sh) + ox, cy + py, 90, 40, 20); } }
    }
    return;
  }
  const e = t - CRACK, fl = Math.max(0, 1 - e / .6) ** 1.6; // long white-out flash, hot core lingers
  if (fl > 0) for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const d = Math.hypot(x - cx, y - cy), v = fl * (330 - d * .45) + Math.max(0, 1 - e / 1.2) * Math.max(0, 260 - d * 4);
    if (v > 0) { buf[i] += v; buf[i + 1] += v * .9; buf[i + 2] += v * .75; }
  }
  // three shock rings, staggered, warm -> cyan -> magenta, thick dithered bands
  [[0, 1, [255, 200, 120]], [.12, .75, [120, 230, 255]], [.28, .55, [255, 110, 200]]].forEach(([d0, sp, c]) => {
    const q = e - d0; if (q <= 0) return;
    const rr = q * Math.max(W, H) * 1.1 * sp, th = 4 + q * 14, fade = Math.max(0, 1 - q / 1.6);
    if (fade > 0) for (let a = 0; a < 6.283; a += .7 / Math.max(rr, 8)) for (let w = 0; w < th; w++) {
      const x = cx + Math.cos(a) * (rr - w) | 0, y = cy + Math.sin(a) * (rr - w) * .9 | 0, g = fade * (1 - w / th) ** .7;
      if (g > BAYER[(y & 3) * 4 + (x & 3)] / 40 + .35) addPx(x, y, c[0] * g, c[1] * g, c[2] * g);
    }
  });
  // shell shards + sparks fly out with streaks, slowing and fading
  if (!sparks) sparks = Array.from({ length: 90 }, (_, n) => ({ a: rnd(0, 6.283), v: rnd(.25, 1) * (n < 14 ? .5 : 1.2), big: n < 14, c: [[255, 240, 200], [255, 170, 80], [140, 230, 255], [255, 120, 210]][n % 4] }));
  const D = Math.max(W, H);
  for (const p of sparks) {
    const life = Math.max(0, 1 - e / (p.big ? 1.6 : 1.1)); if (!life) continue;
    const dist = D * .7 * p.v * (1 - Math.exp(-e * 2.6)), sx = Math.cos(p.a), sy = Math.sin(p.a);
    const L = p.big ? 2 : 3 + 10 * life * p.v;
    for (let k = 0; k < L; k++) { const x = cx + sx * (dist - k) | 0, y = cy + sy * (dist - k) | 0, g = life * (1 - k / L);
      if (p.big) { for (let o = 0; o < 4; o++) setPx(x + (o & 1), y + (o >> 1), 255 * g, 225 * g, 170 * g); } else addPx(x, y, p.c[0] * g, p.c[1] * g, p.c[2] * g); }
  }
  // screen shake (whole canvas), strongest at the crack, gone in ~0.7s
  const k = Math.max(0, 1 - e / .7) ** 2 * 10;
  const z = 1 + .14 * (1 - ss(0, 1, e / 1.9)); // blast pushes the sky toward you, then it settles back into place
  cv.style.transform = z > 1.0005 || k > .1 ? `translate(${(Math.sin(e * 90) * k).toFixed(1)}px, ${(Math.cos(e * 77) * k).toFixed(1)}px) scale(${(z + k * .004).toFixed(4)})` : "";
}
let sparks = null;
let last = 0, lastDraw = 0, raf = 0, clock = 0, work = 8, workN = 0, shown = false;
function frame(ms) {
  raf = requestAnimationFrame(frame);
  if (ms - lastDraw < (reduce ? 1000 / 36 : 1000 / 72)) return;
  lastDraw = ms;
  const rdt = last ? Math.min(.05, (ms - last) / 1000) : .016, dt = rdt * (reduce ? .35 : 1); last = ms; fid++;
  clock += rdt * (reduce ? .25 : 1); // sky clock: slower under reduced motion, pauses with the tab
  const w0 = performance.now();
  TIME.value = ms / 1000;
  if (it < END) { it += rdt * IN; if (!launched && it >= SWIM) launch(); if (it >= END) document.documentElement.classList.remove("intro"); }
  const fk = launched ? 1 : 0; // fish light ramps in at the crack
  if (launched) for (const f of fish) { update(f, dt); pose(f); }
  renderer.render(scene, camera);
  fctx.clearRect(0, 0, W, H); fctx.imageSmoothingQuality = "high"; fctx.drawImage(glc, 0, 0, W, H);
  const fd = fctx.getImageData(0, 0, W, H).data;
  renderSky(clock); buf.set(sky); drawStars(clock); drawFlares(clock); drawComet(rdt); drawShooters(rdt); api.onPixels?.(addPx, clock, W, H, mulPx); introMask(it);
  // glow at half resolution (premultiplied 2x2 average): 4x cheaper, and a halo is smooth anyway
  for (let y = 0, j = 0; y < GH; y++) for (let x = 0; x < GW; x++, j += 3) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = (Math.min(2 * y + dy, H - 1) * W + Math.min(2 * x + dx, W - 1)) * 4, a = fd[i + 3] / 1020 * fk;
      r += fd[i] * a; g += fd[i + 1] * a; b += fd[i + 2] * a;
    }
    bl[j] = sb[j] = r; bl[j + 1] = sb[j + 1] = g; bl[j + 2] = sb[j + 2] = b;
  }
  if ((gt += rdt) > GAP) { gt = 0; gi = (gi + 1) % GHOSTS; ghosts[gi].set(bl); } // snapshot before the blur
  gsum.fill(0);
  for (let k = 1; k < GHOSTS; k++) { // k = age in snapshots; the newest (k=0) is the fish itself
    const g = ghosts[(gi - k + GHOSTS) % GHOSTS], w = .5 * Math.pow(1 - k / GHOSTS, 1.4);
    for (let j = 0; j < gsum.length; j++) gsum[j] += g[j] * w;
  }
  // sb: soft core (dissolves the silhouette edge); bl: wide ethereal halo (3 passes ~ gaussian)
  // same halo size on screen whatever the pixel size
  const R = Math.round(8 / PX); blur(bl, tmp, R, GW, GH); blur(bl, tmp, R, GW, GH); blur(bl, tmp, R, GW, GH); blur(sb, tmp, 1, GW, GH); blur(sb, tmp, 1, GW, GH);
  const sparkle = (fid >> 2) & 3;
  for (let y = 0, i = 0; y < H; y++) for (let x = 0, jr = (y >> 1) * GW * 3; x < W; x++, i += 4) {
    const j = jr + (x >> 1) * 3;
    // sharp form only faintly; mostly the blurred core + halo, added like light so the fish reads as a glow
    const a = fd[i + 3] / 255 * .35 * fk;
    const r = buf[i] * (1 - a) + fd[i] * a + sb[j] * .6 + bl[j] * 1.7 + gsum[j];
    const g = buf[i + 1] * (1 - a) + fd[i + 1] * a + sb[j + 1] * .6 + bl[j + 1] * 1.7 + gsum[j + 1];
    const b = buf[i + 2] * (1 - a) + fd[i + 2] * a + sb[j + 2] * .6 + bl[j + 2] * 1.7 + gsum[j + 2];
    // heavier, shimmering dither wherever fish light falls -> soft, ethereal forms
    const glow = (bl[j] + bl[j + 1] + bl[j + 2] + gsum[j] + gsum[j + 1] + gsum[j + 2]) / 765 + a * .4;
    const amp = 1 + clamp(glow * 3, 0, 1.2);
    const o = BAYER[(y & 3) * 4 + ((x + (amp > 1.8 ? sparkle : 0)) & 3)] * amp;
    const p = PAL[LUT[(clamp(r + o, 0, 255) >> 3) << 10 | (clamp(g + o, 0, 255) >> 3) << 5 | (clamp(b + o, 0, 255) >> 3)]];
    buf[i] = p[0]; buf[i + 1] = p[1]; buf[i + 2] = p[2];
  }
  introTop(it); if (it > SWIM + 2) api.onTop?.(addPx, clock, W, H, mulPx, setPx); // labels wait for the fish to settle
  ctx.putImageData(img, 0, 0);
  api.onFrame?.(dt, clock);
  if (!shown && it > CRACK + 1.5) { shown = true; Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1200))]).then(() => document.documentElement.classList.add("ready")); }
  work = work * .95 + (performance.now() - w0) * .05;
  if (++workN > 120 && work > 12 && qual > 0) {
    qual--; workN = 0; work = 8;
    if (qual === 1) { SSAA = 1; renderer.setSize(W, H, false); } else build();
  }
}
function start() { if (!raf && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); } }
document.addEventListener("visibilitychange", () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else start(); });

build();
if (location.search.includes("debug")) window.__tank = { fish: () => fish, dims: () => [TW, TH], work: () => work, qual: () => qual, comet: () => comet, spawn: () => { cometT = 0; shootT = 0; }, intro: v => { it = v; launched = v >= SWIM; if (launched) launch(); } };
let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(build, 200); });
start();

// shared helpers for the pages built on the tank
export const getFish = () => fish;
export const view = () => ({ W, H, PX, UNIT, TW, TH });
export const toWorldPt = toWorld;
export function toScreen(x, y, z = 0) { const s = CAMD / (CAMD + z); return [(x * s * UNIT + W / 2) * PX, (-y * s * UNIT + H / 2) * PX]; } // sim z points away from the camera
// a point on the fish's spine (u: 0 head .. 1 tail root), bend included, projected through the real camera -> CSS px
const _pv = new THREE.Vector3();
export function fishPoint(f, u, up = 0) {
  _pv.set(.5 - u, up, bz(f, u)); f.group.localToWorld(_pv); _pv.project(camera);
  return [(_pv.x + 1) / 2 * W * PX, (1 - _pv.y) / 2 * H * PX];
}
export const isReduced = () => reduce;
export const pointer = ptr;
export const planet = () => planetAt;
