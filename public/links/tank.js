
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

let zones = [], planetAt, base, mask, sky, layers, cols, LW, LH, skyFull, stars;
const STARC = [[255,255,255],[200,230,255],[255,214,170],[170,240,240],[255,190,220]];
function bakeSky() {
  base = new Uint8ClampedArray(W * H * 3); mask = new Float32Array(W * H * 2);
  sky = new Uint8ClampedArray(W * H * 4).fill(255); skyFull = true;
  const tall = H > W * 1.3, pcx = W * (tall ? .8 : .84), pcy = H * (tall ? .13 : .22), PR = Math.min(W, H) * (tall ? .09 : .075);
  planetAt = { x: pcx * PX, y: pcy * PX, r: PR * PX };
  // keep-out for the fish: the planet, and its label beside it (label sits toward the screen centre)
  const toW = (x, y, r) => ({ x: (x - W / 2) / UNIT, y: -(y - H / 2) / UNIT, r: r / UNIT }), side = pcx > W / 2 ? -1 : 1;
  zones = [toW(pcx, pcy, PR + 14 / PX), toW(pcx + side * (PR + 90 / PX), pcy, 62 / PX)];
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
// lit dust warms up through the nebula's colours instead of popping out of the black as flat orange:
// faint edge dots are violet, then wine and rose, the cycling warm colour at the heart, amber where it's hottest
const EMBER = [[.12, [40,22,70]], [.28, [104,30,96]], [.46, [205,48,76]], [.64, null], [.86, [255,190,100]]]; // null = the warm colour
const RAMP = new Float32Array(64 * 3);
function ramp(wc) {
  for (let q = 0, k = 0; q < 64; q++) {
    const l = q / 63; while (k < EMBER.length - 2 && l > EMBER[k + 1][0]) k++;
    const [a, A] = EMBER[k], [b, B] = EMBER[k + 1], f = ss(a, b, l);
    for (let c = 0; c < 3; c++) RAMP[q * 3 + c] = lerp((A || wc)[c], (B || wc)[c], f);
  }
}
const DRIFT = [[.9, .25, 0], [-1.7, .5, 2], [2.6, -.7, 4]]; // half-res px/s per layer (far -> near) + wobble phase
function cyc(keys, t, T) {
  const p = ((t / T) % 1) * keys.length, i = p | 0, f = ss(0, 1, p - i), a = keys[i], b = keys[(i + 1) % keys.length];
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}
function renderSky(t) {
  const breath = .5 - .5 * Math.cos(t * 2 * Math.PI / 9), br = .8 + .4 * breath * (reduce ? .3 : 1);
  const t0 = cyc(TINT0, t, 80), t1 = cyc(TINT1, t + 30, 110); ramp(cyc(WARM, t, 60));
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
      const e3 = (lit < 1 ? lit * 63 | 0 : 63) * 3;
      if (lit > .12 && cx * cx + cy2 <= lit * lit * 2.6) { r = RAMP[e3]; g = RAMP[e3 + 1]; b = RAMP[e3 + 2]; }
      else if (lit > .15) { const w = .25 * lit; r += RAMP[e3] * w; g += RAMP[e3 + 1] * w; b += RAMP[e3 + 2] * w; } // the gaps glow faintly in the same colour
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
const bz = (f, u) => Math.sin(f.ph - u * (f.sp.wk || 5.65)) * (.012 + .17 * Math.pow(u, f.sp.we || 2.4)) * (.2 + .8 * f.beat)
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
  const wk = f.sp.wk || 5.65, wa = sp.kind === "tail" ? .46 * (.3 + .7 * f.beat) : .13;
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
    L: S.L * rnd(.95, 1.1), max: rnd(.75, 1), ph: rnd(0, 6), ph2: rnd(0, 6), speed: .5, pitch: 0,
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
const inZone = (x, y, m = 0) => zones.some(z => Math.hypot(x - z.x, y - z.y) < z.r + m);
function update(f, dt) {
  let tx, ty, tz; f.chase = 0;
  const now = performance.now(), lured = !f.hold && (ptr.on || (ptr.hover && now - ptr.hover < 2500));
  if (f.lured && !lured) { f.tt = 0; f.mode = 0; f.mt = rnd(1.5, 3); } // finger lifted: glide off, resume roaming
  f.lured = lured;
  if (f.hold) { tx = f.hold.x; ty = f.hold.y; tz = 1.5; f.mode = 0; f.mt = 1; f.flare = 1; } // tapped: hover in place, facing out
  else if (food.length && warpT < 0) { // food in the water: go for the nearest pellet
    let bd = 1e9; for (const p of food) { const d = Math.hypot(p.x - f.x, p.y - f.y); if (d < bd) { bd = d; tx = p.x; ty = p.y; } }
    tz = 0; f.chase = 1;
  }
  else if (lured) { // gather round the finger, each on its own slow orbit (separation keeps them apart)
    const a = f.id * 2.1 + now * .0003;
    tx = clamp(ptr.x + Math.cos(a) * 1.1, 1 - TW, TW - 1); ty = clamp(ptr.y + Math.sin(a) * .6, 1 - TH, TH - 1); tz = Math.sin(a * .7) * .8;
    if (inKeep(tx, ty, .8)) ty = keep.t + .8;
    f.mode = 1; f.mt = Math.max(f.mt, .5);
  } else {
    if ((f.tt -= dt) < 0 || Math.hypot(f.tx - f.x, f.ty - f.y, f.tz - f.z) < 1) {
      f.tx = rnd(-TW, TW) * .8; f.ty = lerp(wy0, TH * .8, Math.random()); f.tz = rnd(-DEPTH, DEPTH) * .9; f.tt = rnd(5, 10);
      for (let i = 0; i < 12 && (inKeep(f.tx, f.ty, 1) || inZone(f.tx, f.ty, 1.2) || Math.hypot(f.tx - f.x, f.ty - f.y) < Math.min(TW, TH) * .9); i++) { f.tx = rnd(-TW, TW) * .8; f.ty = lerp(wy0, TH * .8, Math.random()); }
      if (inKeep(f.tx, f.ty, 1)) f.ty = keep.t + 1.2; // out of tries: never aim behind the name
    }
    tx = f.tx; ty = f.ty; tz = f.tz;
  }
  // burst-and-coast: 2–3 strong tail beats (~0.5 s each), then a decelerating glide
  if ((f.mt -= dt) < 0) { f.mode ^= 1; f.mt = f.mode ? rnd(.9, 1.3) : f.chase ? rnd(.5, 1.1) : rnd(1.4, 2.4); if (f.mode) f.stroke = 0; } // one deep stroke, then a long coast
  f.beat = lerp(f.beat, f.mode ? 1 : .15, 1 - Math.pow(.02, dt));
  let dx = tx - f.x, dy = (ty - f.y) * (lured || H > W ? 1 : .6), dz = tz - f.z; // tall phone screens: climb/dive freely when called
  const dl = Math.hypot(dx, dy, dz) || 1, want = f.max * (f.mode ? (lured ? 1.6 : 1.5) : .8) * (.45 + .55 * Math.min(1, dl / 2)), gain = f.mode ? 1.6 : .16;
  let ax = (dx / dl * want - f.vx) * gain, ay = (dy / dl * want - f.vy) * gain, az = (dz / dl * want - f.vz) * gain;
  let sx = ax, sz = az; // what the seek wanted, before we stop it from braking: this still decides which way to turn
  { const hx = Math.cos(f.yaw), hz2 = Math.sin(f.yaw), fw = ax * hx + az * hz2;
    if (fw < 0) { ax -= fw * hx; az -= fw * hz2; } } // a target behind us never makes the fish brake: it keeps swimming forward and arcs round
  ay += Math.sin(f.bob += dt * .8) * .12 * (1 - f.beat); // buoyancy drift while gliding
  const fx = ax, fz = az, m = lured ? 1 : 2.4, mx = Math.min(m, TW * .3), my = Math.min(m, TH * .3), k = 4; // walls push from a margin that fits the tank: a phone is only ~2.6 units from centre to edge // fx/fz: seek accel after the no-braking filter; walls, name block and neighbours add on top
  const ps = CAMD / (CAMD + f.z), BX = TW / ps, BY = TH / ps; // tank edge at this fish's depth, so it never drifts off screen
  if (f.x > BX - mx) ax -= (f.x - BX + mx) * k; if (f.x < -BX + mx) ax += (-BX + mx - f.x) * k;
  if (f.y > BY - my) ay -= (f.y - BY + my) * k; if (f.y < -BY + my) ay += (-BY + my - f.y) * k;
  if (f.z > DEPTH - m) az -= (f.z - DEPTH + m) * k; if (f.z < -DEPTH + m) az += (-DEPTH + m - f.z) * k;
  const kx = f.x * ps, ky = f.y * ps; // where the fish sits on screen: a near fish projects further into the corner than its world x/y say
  if (!f.hold && inKeep(kx, ky, 1.4)) { // steer clear of the name block: up and out, harder the deeper in
    const pr = keep.r + 1.4 - kx, pt = keep.t + 1.4 - ky;
    if (pt <= pr) ay += Math.min(pt, 2.5) * 5; else ax += Math.min(pr, 2.5) * 5;
    if (kx < keep.r && ky < keep.t) { if (pt <= pr) f.y += Math.min(pt, 1) * 4 * dt; else f.x += Math.min(pr, 1) * 4 * dt; } // already inside: slide out the short way so it's never stuck underneath
  }
  if (warpT < 0) for (const z of zones) { // swim round the planet and its label, never over them (the warp pulls them in on purpose)
    const zx = f.x - z.x, zy = f.y - z.y, d = Math.hypot(zx, zy) || .01, R = z.r + f.L * .9;
    if (d < R + 1) { const s = Math.min(R + 1 - d, 2.5) * 5 / d; ax += zx * s; ay += zy * s; }
    if (d < R) { f.x += zx / d * (R - d) * 4 * dt; f.y += zy / d * (R - d) * 4 * dt; } // already inside: slide out
  }
  for (const o of fish) if (o !== f && outFish(o)) { // fish still waiting offscreen don't push
    const ox = f.x - o.x, oy = f.y - o.y, oz = (f.z - o.z) * .08, d = Math.hypot(ox, oy, oz); // depth barely counts: fish never stack on screen
    if (d < 3.6 && d > 0) { const s = (3.6 - d) * 1.5 / d; ax += ox * s; ay += oy * s; az += oz * s; }
    const minD = (f.L + o.L) * 1.9, dp = Math.hypot(ox, oy) || .01; // screen-plane gap: one fish must never hide behind another, whatever its depth
    if (dp < minD) { const c = (minD - dp) / dp * .5; f.x += ox * c; f.y += oy * c; }
  }
  sx += ax - fx; sz += az - fz; // those push the wanted heading too, so fish swing away from walls instead of stalling
  const al = Math.hypot(ax, ay, az), amax = 1.2;
  if (al > amax) { ax *= amax / al; ay *= amax / al; az *= amax / al; }
  f.vx += ax * dt; f.vy += ay * dt; f.vz += az * dt;
  let sp = Math.hypot(f.vx, f.vy, f.vz);
  f.burst = Math.max(0, (f.burst || 0) - dt); // hatch impulse: the betta shoots out of the shell, easing to a cruise
  // speed: steering above only picks the direction. When roaming, each tail stroke pushes the fish forward
  // (swelling and fading with the sweep) and water drag lets it coast down slowly; one wave carries it a long way
  let spd = sp;
  if (!lured && !f.hold) {
    f.spd ??= sp;
    if (f.stroke != null && f.stroke < 1) { f.stroke += dt; f.spd += Math.sin(Math.PI * Math.min(1, f.stroke)) * f.max * 1.7 * dt; }
    f.spd -= f.spd * .42 * dt; spd = f.spd;
  }
  const lim = clamp(spd, f.max * .4, f.max * (lured ? 1.65 : 1.6) * (1 + 2.2 * ss(0, 1.4, f.burst)));
  f.spd = lim;
  f.vx *= lim / sp; f.vy *= lim / sp; f.vz *= lim / sp; sp = lim;
  // a fish goes where its head points: steering only sets a wanted heading, the head turns toward it
  // with limited, eased angular speed (wider, slower arcs when gliding), and velocity follows the head
  let dyaw = Math.atan2(f.vz + sz, f.vx + sx) - f.yaw; // heading wanted ~1 s ahead
  dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw)); // shortest way round
  const maxT = .22 + .24 * f.beat + (lured ? .5 : 0) + (f.chase ? .35 : 0); // rad/s: ~8°/s gliding, ~20°/s mid-burst, quicker when called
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
    const b = Math.pow(.55, dt); if (sp * b > f.max * .35) { f.vx *= b; f.vy *= b; f.vz *= b; f.spd *= b; } f.flare = 1;
  }
  f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
  if (food.length && Math.abs(f.z) < 1.4) { const hx = f.x + Math.cos(f.yaw) * f.L * .45, hy = f.y;
    for (let i = food.length; i--;) if (Math.hypot(food[i].x - hx, food[i].y - hy) < .42) { crumbs.push({ x: food[i].x, y: food[i].y, t: 0 }); food.splice(i, 1); } }
  { const q = CAMD / (CAMD + f.z), bx = (TW - .5) / q, by = (TH - .6) / q; // hard stop: the whole fish stays in view
    if (f.entering) { if (Math.abs(f.x) < bx * .85) f.entering = 0; } else
    if (Math.abs(f.x) > bx) { f.x = Math.sign(f.x) * bx; f.vx *= .5; } if (Math.abs(f.y) > by) { f.y = Math.sign(f.y) * by; f.vy *= .5; } }
  f.roll = lerp(f.roll, clamp(f.yawRate * .3, -.5, .5), .06); // bank into turns
  f.ph += dt * (.8 + 2.6 * f.beat); // slow, deep beats instead of a flutter f.ph2 += dt * (.7 + sp * .5); f.dt = dt; f.speed = sp / f.max;
  f.idle = clamp(1 - f.speed, 0, 1); f.ph3 += dt * (3 + 2 * f.idle); f.gph += dt * (2.2 + 1.5 * f.beat);
  f.flare = lerp(f.flare, clamp(Math.abs(f.yawRate) * .5 + (f.mode ? 0 : Math.max(0, f.speed - .4)), 0, 1), .1);
}

// ===== input: a finger (or held/hovering mouse) calls the fish; lifting it lets them go =====
const ptr = { x: 0, y: 0, on: false, hover: 0 };
const toWorld = (cx, cy) => [(cx / PX - W / 2) / UNIT, -(cy / PX - H / 2) / UNIT];
// ===== fish food: a tap scatters a pinch of pellets. They spread a little, then sink with water drag to a slow
// drift, each wobbling side to side on its own rhythm; fish chase the nearest, uneaten ones fade out at the bottom
const food = [], crumbs = [];
function dropFood(cx, cy) {
  const [x, y] = toWorld(cx, cy);
  for (let i = 0, n = 4 + (Math.random() * 2 | 0); i < n; i++) {
    const a = rnd(0, 6.283), s = rnd(.15, .5);
    food.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s * .6 + .2, ph: rnd(0, 6.3), wob: rnd(.6, 1.2), age: 0 });
  }
  if (food.length > 30) food.splice(0, food.length - 30);
}
function stepFood(dt) {
  const drag = Math.exp(-1.8 * dt);
  for (let i = food.length; i--;) {
    const p = food[i]; p.age += dt;
    p.vy -= .5 * dt; p.vx *= drag; p.vy *= drag;                                  // sinks to a slow terminal drift
    p.x += (p.vx + Math.sin(p.age * p.wob * 2.2 + p.ph) * .16) * dt; p.y += p.vy * dt; // and wobbles as it goes
    if (p.y < -TH - .8) food.splice(i, 1);
  }
  for (let i = crumbs.length; i--;) if ((crumbs[i].t += dt) > .45) crumbs.splice(i, 1);
}
function drawFood(t) { // a warm pellet with a soft glow, twinkling; an eaten one bursts into a ring of sparks
  for (const p of food) {
    const x = Math.round(p.x * UNIT + W / 2), y = Math.round(-p.y * UNIT + H / 2), tw = .75 + .25 * Math.sin(t * 5 + p.ph), a = Math.min(1, p.age * 4);
    const R = Math.max(4, Math.round(2.6 / PX * 2)), c = R > 4 ? 2 : 1; // same size on screen whatever the pixel size
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const d = Math.hypot(dx, dy); if (d > c && d <= R) { const g = (1 - d / (R + .2)) * .55 * tw * a; addPx(x + dx, y + dy, 255 * g, 140 * g, 55 * g); } }
    for (let dy = -c + 1; dy <= c; dy++) for (let dx = -c + 1; dx <= c; dx++) setPx(x + dx, y + dy, 255 * a, (dx || dy ? 214 : 240) * a, (dx || dy ? 150 : 200) * a);
  }
  for (const c of crumbs) {
    const x = c.x * UNIT + W / 2, y = -c.y * UNIT + H / 2, r = 2 + c.t * 18, a = 1 - c.t / .45;
    for (let k = 0; k < 7; k++) { const an = k * .898 + c.t * 4; addPx(Math.round(x + Math.cos(an) * r), Math.round(y + Math.sin(an) * r), 255 * a, 220 * a, 150 * a); }
  }
}
const setPtr = e => { [ptr.x, ptr.y] = toWorld(e.clientX, e.clientY); };
addEventListener("pointerdown", e => { if (!e.target.closest("a,button,[data-ui]") && !api.onDown?.(e)) dropFood(e.clientX, e.clientY); });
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
  // ~1.5 css px (1.25 on phones), snapped to whole device pixels so every tank pixel is the same size on screen
  const dpr = devicePixelRatio || 1;
  PX = Math.max(1, Math.round((innerWidth < 700 ? 1.25 : 1.5) * dpr)) / dpr + (qual === 0 ? .5 : 0); // fine enough to read through; lowest quality: back to the old, chunkier size
  W = Math.max(64, Math.ceil(innerWidth / PX)); H = Math.max(64, Math.ceil(innerHeight / PX));
  cv.width = fc.width = W; cv.height = fc.height = H;
  UNIT = Math.min(Math.min(W, H) / 6.5, 85 / PX); // ponytail: fixed cap; desktops get a smaller fish in a bigger tank, phones are unaffected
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
  keep = kr ? { r: (kr.right / PX - W / 2) / UNIT + .6 + 60 / PX / UNIT, t: -(kr.top / PX - H / 2) / UNIT + .4 + 56 / PX / UNIT } : null; // + room for the label hanging under the fish (and half its width)
  wy0 = TH - top > 3.5 ? top - 1 : -TH * .75;
  camera.aspect = W / H; camera.fov = 2 * Math.atan(H / 2 / UNIT / CAMD) * 180 / Math.PI; camera.updateProjectionMatrix();
  if (!fish.length) fish = Array.from({ length: 3 }, (_, i) => makeFish(i)); // one betta, one goldfish, one oranda
}

// ===== loop =====
// <=60 fps (<=30 with reduced motion) so 90/120 Hz phones don't burn extra battery; stops while hidden;
// steps quality down (fish supersampling, then pixel size) if a frame's work stays over ~12 ms.
// afterimage: a few stepped snapshots of the fish light (half-res), summed back in fading behind the fish
const GHOSTS = 7, GAP = .1; let ghosts = [], gsum = null, gi = 0, gt = 0;
// ===== intro: "candled egg" (the tap card, brought to life) =====
// A blinking pixel swells into an egg lit from inside: the betta curled in the shell, glowing through it. It
// stirs; each jolt rocks the egg and runs the crack a little further; a chip pops out and a shaft of light
// escapes; the shell splits in two, the betta swims out, the sky blooms behind it and the others swim in.
// Full length on the first visit, 2.2x after; tap/key skips to the hatch; reduced motion skips it all.
const seen = (() => { try { return localStorage.getItem("hatched"); } catch { return 1; } })();
const IN = reduce || location.search.includes("nointro") ? 0 : seen ? 2.2 : 1; // playback speed: 0 = off
let it = IN ? 0 : 99, launched = !IN, hatched = !IN; // intro clock (s, full-length units)
const FORM = .55, GROWN = 1.7, CRACK = 4.6, SWIM = CRACK + 1.5, END = SWIM + 2.2;
const JOLTS = [.2, .38, .53, .65, .76, .85, .93]; // fractions of GROWN..CRACK: rock the egg, run the crack further
const BEAM = .93;                                  // the last jolt knocks a chip out; light pours through
if (IN) { document.documentElement.classList.add("intro"); try { localStorage.setItem("hatched", 1); } catch {} }
const skip = () => { if (it < CRACK) it = CRACK - .01; };
addEventListener("pointerdown", skip, { capture: true }); addEventListener("keydown", skip);
const eOutCubic = t => 1 - (1 - clamp(t, 0, 1)) ** 3, eOutExpo = t => (t = clamp(t, 0, 1)) >= 1 ? 1 : 1 - 2 ** (-10 * t);
const eOutBack = t => { t = clamp(t, 0, 1) - 1; return 1 + 2.4 * t ** 3 + 1.4 * t * t; };
const eInOut = t => .5 - .5 * Math.cos(Math.PI * clamp(t, 0, 1));
const outFish = f => !IN || f.out;
function hatch() { // the betta leaves through the crack: from the egg's centre, bursting up and to the right
  hatched = true; const f = fish[0]; f.out = 1;
  f.x = 0; f.y = -.15; f.z = 0; f.yaw = 0; f.pitch = .35; f.vx = f.max * 3; f.vy = f.max * 1.4; f.vz = 0; f.burst = 1.4;
  f.mode = 1; f.mt = 2.4; f.beat = 1; f.speed = 1; f.tx = TW * .5; f.ty = TH * .5; f.tz = 0; f.tt = 3.5;
  for (const fin of f.fins) fin.init = 0;
}
function launch() { // the others enter from offscreen, alternating sides, heading inward
  launched = true;
  fish.forEach((f, n) => {
    if (f.out) return; f.out = 1;
    const side = n % 2 ? 1 : -1;
    f.x = side * (TW + 1.1 + n * .35); f.y = [TH * .35, -TH * .05, TH * .1][n % 3]; f.z = 0;
    f.vx = -side * f.max * 1.3; f.vy = 0; f.vz = 0; f.yaw = side > 0 ? Math.PI : 0; f.speed = 1;
    f.tx = -side * TW * .25; f.ty = f.y; f.tz = 0; f.tt = 4; f.entering = 1;
    for (const fin of f.fins) fin.init = 0;
  });
}
// how much of the scene is visible at intro time t: none before the hatch, then a disc blooming from the egg
function introMask(t) {
  if (t >= END) return;
  const cx = W / 2, cy = H / 2, D = Math.hypot(cx, cy) + 12;
  const R = t < CRACK ? -1 : D * eOutCubic((t - CRACK) / 1.7);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const d = Math.hypot(x - cx, y - cy), k = R < 0 ? 0 : clamp((R - d) / 14, 0, 1);
    if (k < 1) { buf[i] *= k; buf[i + 1] *= k; buf[i + 2] *= k; }
  }
}
// --- the egg's light: one ramp (black -> crimson -> orange -> amber -> white-hot) and the site's palette ---
const HEAT = [[0, 0, 0, 0], [.15, .22, .02, .07], [.35, .55, .06, .08], [.6, .9, .28, .07], [.85, 1, .58, .18], [1.1, 1, .83, .48], [1.45, 1, .97, .86]];
const HEATL = new Float32Array(3 * 256); // v in 0..1.6 -> rgb 0..255
for (let i = 0; i < 256; i++) {
  const v = i / 255 * 1.6; let k = 1; while (k < HEAT.length - 1 && HEAT[k][0] < v) k++;
  const [p0, ...c0] = HEAT[k - 1], [p1, ...c1] = HEAT[k], f = clamp((v - p0) / (p1 - p0), 0, 1);
  for (let c = 0; c < 3; c++) HEATL[i * 3 + c] = lerp(c0[c], c1[c], f) * 255;
}
const hv = v => clamp(Math.round(v / 1.6 * 255), 0, 255) * 3;
function putQ(x, y, r, g, b, amp) { // write one tank pixel, ordered-dithered into the palette like everything else
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4, o = BAYER[(y & 3) * 4 + (x & 3)] * amp;
  const p = PAL[LUT[(clamp(r + o, 0, 255) >> 3) << 10 | (clamp(g + o, 0, 255) >> 3) << 5 | (clamp(b + o, 0, 255) >> 3)]];
  buf[i] = p[0]; buf[i + 1] = p[1]; buf[i + 2] = p[2];
}
// betta outline (520 x 300 drawing space): the same silhouette as the card
const BODY = [[480, 150], [466, 132], [440, 118], [400, 110], [350, 112], [305, 124], [270, 140], [270, 158], [305, 172], [355, 184], [410, 184], [450, 172], [472, 160]].map(([x, y]) => [x, 147 + (y - 147) * 1.25]);
const FINS = [[[276, 142], [240, 112], [196, 84], [150, 70], [112, 76], [124, 94], [80, 104], [60, 132], [86, 142], [54, 168], [70, 196], [104, 200], [86, 228], [118, 246], [156, 232], [168, 254], [204, 236], [240, 196], [276, 158]],
  [[390, 112], [370, 80], [336, 56], [292, 46], [262, 52], [284, 70], [300, 104], [330, 116]],
  [[392, 184], [360, 214], [318, 236], [280, 244], [292, 222], [300, 196], [330, 180]],
  [[412, 166], [402, 190], [388, 200], [384, 186], [396, 168]]];
// the crack, hand-placed in egg units (x/a, y/b): a zigzag down from the crown, two branches; drawn in this order
const CRACKS = [[[.08, -.95], [-.06, -.78], [.1, -.62]], [[.1, -.62], [-.04, -.46], [.12, -.3]], [[.1, -.62], [.3, -.55], [.42, -.66], [.58, -.6]],
  [[-.04, -.46], [-.24, -.4], [-.36, -.5], [-.52, -.44]], [[.12, -.3], [.02, -.14], [.14, .02], [.05, .16]]].flatMap(l => l.slice(1).map((p, i) => [l[i], p]));
const CRK_AT = [1, 2, 4, 6, 8, 10, CRACKS.length]; // segments showing after each jolt
const ecv = document.createElement("canvas"), ectx = ecv.getContext("2d", { willReadFrequently: true });
let EL = null; // egg layers: [shape, body, crack] x {sharp, r1, r3, r7}
function eggLayers(a, b, sway, nCrack, lit) {
  const cw = Math.ceil(a * 2.4) + 4, ch = Math.ceil(b * 2) + 4;
  if (ecv.width !== cw || ecv.height !== ch) { ecv.width = cw; ecv.height = ch; EL = [0, 1, 2, 3].map(() => new Float32Array(cw * ch * 3)); }
  const c = ectx, ox = cw / 2, oy = ch / 2;
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cw, ch); c.globalCompositeOperation = "source-over";
  const fw = a * 2.05, k = fw / 520, fr = (-16 + sway * 7) * Math.PI / 180, fx = ox - a * .02 + sway * a * .04, fy = oy + b * .14;
  const T = (x, y) => [fx + ((x - 260) * Math.cos(fr) - (y - 150) * Math.sin(fr)) * k, fy + ((x - 260) * Math.sin(fr) + (y - 150) * Math.cos(fr)) * k];
  const poly = (pts, col) => { c.fillStyle = col; c.beginPath(); pts.forEach((p, i) => { const [x, y] = T(...p); i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.closePath(); c.fill(); };
  for (const f of FINS) poly(f, "rgb(184,0,0)"); poly(BODY, "rgb(255,255,0)");
  c.globalCompositeOperation = "lighter"; c.strokeStyle = "rgb(0,0,255)"; c.lineWidth = 1; c.lineCap = "square"; c.beginPath();
  for (let s = 0; s < Math.min(nCrack, CRACKS.length); s++) {
    const [[x1, y1], [x2, y2]] = CRACKS[s], f = clamp(nCrack - s, 0, 1);
    c.moveTo(ox + x1 * a, oy + y1 * b); c.lineTo(ox + lerp(x1, x2, f) * a, oy + lerp(y1, y2, f) * b);
  }
  c.stroke();
  const d = c.getImageData(0, 0, cw, ch).data, [rx, ry] = T(300, 150), L0 = EL[0];
  for (let y = 0, i = 0, j = 0; y < ch; y++) for (let x = 0; x < cw; x++, i += 4, j += 3) {
    const body = d[i + 1] / 255, fins = d[i] / 255 * (body ? 1 : .62 + .38 * Math.sin(Math.atan2(y - ry, x - rx) * 30) ** 2);
    L0[j] = Math.max(body, fins) * lit; L0[j + 1] = body * lit; L0[j + 2] = d[i + 2] / 255;
  }
  for (const [n, R] of [[1, 1], [2, 2], [3, 5]]) { EL[n].set(L0); blur(EL[n], tmp2(cw * ch), R, cw, ch); blur(EL[n], tmp2(cw * ch), R, cw, ch); }
  return [cw, ch];
}
let _t2 = null; const tmp2 = n => (_t2 && _t2.length >= n * 3 ? _t2 : (_t2 = new Float32Array(n * 3)));
// one half of the broken shell, in its own frame: ember outside, white-hot along the jagged break; the bottom
// half is an open bowl you can see into, light still pooled inside
function piece(u, v, a, b, top, edge) {
  const yr = v / b, xr = u / (a * (1 + .13 * yr)), d = Math.hypot(xr, yr), zig = .1 * (Math.abs((((xr * 3.2) % 1) + 1) % 1 - .5) - .25);
  const side = clamp(.5 + .5 * (xr * .8 - yr * .6), 0, 1), outer = .26 + .34 * side * Math.sqrt(clamp(1 - d * d, 0, 1));
  if (top) return d < 1 && yr < -.1 + zig ? outer + edge * Math.exp(-(((yr + .1 - zig) / .07) ** 2)) : -1;
  const ed = Math.hypot(xr / .97, (yr + .1) / .26);
  if (ed < 1) return .18 + .55 * clamp(1 - ed, 0, 1) ** 1.5 * clamp((yr + .1) / .26 + .6, 0, 1) + edge * Math.exp(-(((ed - 1 + zig) / .1) ** 2));
  return d < 1 && yr > -.1 ? outer + edge * Math.exp(-(((ed - 1 + zig) / .1) ** 2)) : -1;
}
// crisp pixel layer on top of everything: cursor, egg, beam, flash, rings, shell halves
function introTop(t) {
  if (t >= END) return;
  const cx = W / 2 | 0, cy = H / 2 | 0, u = Math.max(1, Math.round(3 / PX * 2));
  if (t < FORM) { // blinking cursor pixel
    if ((t * 3.2 | 0) % 2 === 0) for (let y = 0; y < u; y++) for (let x = 0; x < u; x++) setPx(cx + x, cy + y, 255, 236, 200);
    return;
  }
  const B = Math.round(Math.min(W, H) * .19), A = B * .74;
  if (t < CRACK) {
    const grow = eOutBack((t - FORM) / (GROWN - FORM)), lit = eInOut((t - FORM - .3) / 1.2);  // swells from the pixel; the fish's light comes up
    const k = clamp((t - GROWN) / (CRACK - GROWN), 0, 1); let jolt = 0, steps = 0, since = 9;
    for (const j of JOLTS) if (k >= j) { steps++; since = (k - j) * (CRACK - GROWN); }
    jolt = steps ? Math.exp(-since * 6) : 0;                                                    // decays after each jolt
    const rock = jolt * Math.sin(since * 34) * (.07 + .07 * steps / JOLTS.length) + Math.sin(t * 2.1) * .012 * lit; // damped rock + idle sway
    const hop = Math.round(-jolt * 2.5 * Math.abs(Math.sin(since * 17)));
    const crackN = steps ? lerp(CRK_AT[steps - 2] || 0, CRK_AT[steps - 1], eOutCubic(since / .22)) : 0;
    const sway = Math.sin(t * 1.7) * .6 + jolt * Math.sin(since * 25) * 1.4;                    // the fish stirs inside, flinches at each jolt
    const breath = .86 + .14 * Math.sin(t * 3.1) + .5 * jolt;
    const a = A * grow, b = B * grow, [cw, ch] = eggLayers(A, B, sway, crackN, lit * breath);
    const beamT = k >= BEAM ? (k - BEAM) * (CRACK - GROWN) : -1, beamL = Math.max(W, H) * eOutExpo(beamT / .55);
    const hx = .58 * A, hy = -.6 * B, ba = -52 * Math.PI / 180, bux = Math.cos(ba), buy = Math.sin(ba);
    const cr = Math.cos(rock), sr = Math.sin(rock), px0 = cx, py0 = cy + b;                     // rocks on its base
    const reach = (b + Math.max(W, H)) | 0, x0 = beamT >= 0 ? 0 : Math.max(0, cx - a * 3.4 | 0), x1 = beamT >= 0 ? W : Math.min(W, cx + a * 3.4 | 0);
    const y0 = beamT >= 0 ? 0 : Math.max(0, cy - b * 2.6 | 0), y1 = beamT >= 0 ? H : Math.min(H, cy + b * 2.6 | 0);
    const L0 = EL[0], L1 = EL[1], L2 = EL[2], L3 = EL[3], amp = 1.7;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const qx = x - px0, qy = y - py0 - hop, lu = (qx * cr + qy * sr) / grow, lv = (-qx * sr + qy * cr) / grow + B; // egg frame, full size
      const dy = lv / B, d = Math.hypot(lu / (A * (1 + .13 * dy)), dy);
      let v;
      if (d < 1) {
        const ix = Math.round(lu + cw / 2), iy = Math.round(lv + ch / 2), j = (clamp(iy, 0, ch - 1) * cw + clamp(ix, 0, cw - 1)) * 3;
        v = (.34 + .3 * clamp(1 - (d / .98) ** 2, 0, 1) ** 1.2) * lerp(.8, 1, lit) * clamp((t - FORM) / .35, .35, 1)
          + L0[j] * .3 + L1[j] * .42 + L2[j] * .2 + L3[j] * .16 + L1[j + 1] * .32
          + L0[j + 2] * 1.3 + L1[j + 2] * 1.2 + L2[j + 2] * .6;
        const hr = Math.hypot(lu - hx, lv - hy), ha = Math.atan2(lv - hy, lu - hx);              // the chip knocked out by the last jolt
        if (beamT >= 0) v = hr < B * .1 * eOutBack(beamT / .25) * (1 + .3 * Math.sin(5 * ha + 1)) ? 1.5 : v + .5 * Math.exp(-hr / (B * .15));
        const o = HEATL.subarray(hv(v), hv(v) + 3); putQ(x, y, o[0], o[1], o[2], amp);
      } else {
        const o2 = d - 1, th = Math.atan2(lv, lu);
        const rays = (Math.sin(5 * th + 1) + Math.sin(9 * th + 4) + Math.sin(13 * th + 2) + Math.sin(21 * th + 5)) / 4;
        v = (.5 * Math.exp(-o2 * 4.5) + .26 * Math.exp(-o2 * 2.3) * (.5 + .8 * Math.max(0, rays) ** 1.5)) * lerp(.45, 1, lit) * grow * (1 + .6 * jolt);
        if (beamT >= 0) {
          const bx = lu - hx, by = lv - hy, tt = bx * bux + by * buy, pp = -bx * buy + by * bux, w = 3 + Math.max(0, tt) * .3;
          if (tt > 0 && tt < beamL) v += Math.exp(-((pp / w) ** 2)) * Math.exp(-tt / (Math.min(W, H) * .5)) * (.45 + .55 * vnoise(pp / w * 4, 3)) * 1.05 * clamp((beamL - tt) / 10, 0, 1);
        }
        if (v < .02) continue;
        const i = (y * W + x) * 4, o = HEATL.subarray(hv(v), hv(v) + 3);
        putQ(x, y, buf[i] + o[0], buf[i + 1] + o[1], buf[i + 2] + o[2], amp);
      }
    }
    if (beamT >= 0) for (let n = 0; n < 9; n++) { // shell flecks riding out on the beam
      const tt = ((beamT * 60 + n * 23) % (beamL * .8)) + 6, pp = Math.sin(n * 7.3) * 3;
      const lu = hx + bux * tt - buy * pp, lv = hy + buy * tt + bux * pp - B;
      setPx(Math.round(px0 + lu * cr - lv * sr), Math.round(py0 + hop + lu * sr + lv * cr), 255, 225, 170);
    }
    return;
  }
  const e = t - CRACK, fl = Math.max(0, 1 - e / .5) ** 1.8; // white-out flash, hot core lingers a moment
  if (fl > 0) for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    const d = Math.hypot(x - cx, y - cy), v = fl * (260 - d * 1.1) + Math.max(0, 1 - e / .8) * Math.max(0, 230 - d * 4.5);
    if (v > 0) { buf[i] += v; buf[i + 1] += v * .9; buf[i + 2] += v * .75; }
  }
  // two shock rings, warm then the planet's blue, thick dithered bands
  [[0, 1, [255, 200, 120]], [.14, .7, [120, 210, 255]]].forEach(([d0, sp, c]) => {
    const q = e - d0; if (q <= 0) return;
    const rr = eOutCubic(q / 1.4) * Math.max(W, H) * .95 * sp, th = 3 + q * 10, fade = Math.max(0, 1 - q / 1.4);
    if (fade > 0) for (let a = 0; a < 6.283; a += .7 / Math.max(rr, 8)) for (let w = 0; w < th; w++) {
      const x = cx + Math.cos(a) * (rr - w) | 0, y = cy + Math.sin(a) * (rr - w) * .9 | 0, g = fade * (1 - w / th) ** .7;
      if (g > BAYER[(y & 3) * 4 + (x & 3)] / 40 + .35) addPx(x, y, c[0] * g, c[1] * g, c[2] * g);
    }
  });
  // sparks + small shell shards fly out, slowing and fading
  if (!sparks) sparks = Array.from({ length: 70 }, (_, n) => ({ a: rnd(0, 6.283), v: rnd(.25, 1) * (n < 12 ? .45 : 1.1), big: n < 12, c: [[255, 240, 200], [255, 170, 80], [140, 230, 255], [255, 120, 210]][n % 4] }));
  const D = Math.max(W, H);
  for (const p of sparks) {
    const life = Math.max(0, 1 - e / (p.big ? 1.5 : 1)); if (!life) continue;
    const dist = D * .6 * p.v * (1 - Math.exp(-e * 2.6)), sx = Math.cos(p.a), sy = Math.sin(p.a), L = p.big ? 2 : 3 + 9 * life * p.v;
    for (let k = 0; k < L; k++) { const x = cx + sx * (dist - k) | 0, y = cy + sy * (dist - k) | 0, g = life * (1 - k / L);
      if (p.big) { for (let o = 0; o < 4; o++) setPx(x + (o & 1), y + (o >> 1), 255 * g, 225 * g, 170 * g); } else addPx(x, y, p.c[0] * g, p.c[1] * g, p.c[2] * g); }
  }
  // the two halves of the shell: the cap tumbles up and away, the bowl drifts down; both fizzle out
  const E = eOutCubic(e / 1.1), fade = 1 - clamp((e - .45) / .8, 0, 1), edge = .95 * (1 - .55 * E), sc = 1 - .45 * E; // halves tumble away, shrinking into the distance
  if (fade > 0) for (const [top, dx, dy, rot] of [[1, -1.1 * A - .3 * A * e, -1.6 * B - .25 * B * e, -1.3], [0, -.9 * A - .2 * A * e, 1.1 * B + .15 * B * e, .55]]) {
    const pcx = cx + dx * E, pcy = cy + dy * E - (top ? 0 : 0), r = rot * E, c = Math.cos(r), s = Math.sin(r);
    const R = B * 1.3 | 0;
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      const lu = (x * c + y * s) / sc, lv = (-x * s + y * c) / sc, v = piece(lu, lv, A, B, top, edge);
      if (v < 0 || fade <= BAYER[((y + 64) & 3) * 4 + ((x + 64) & 3)] / 20 + .5) continue;
      const o = HEATL.subarray(hv(v), hv(v) + 3); putQ(Math.round(pcx + x), Math.round(pcy + y), o[0], o[1], o[2], 1.4);
    }
  }
  // the blast shakes the view and pushes the sky toward you, then it settles back
  const k = Math.max(0, 1 - e / .6) ** 2 * 6, z = 1 + .1 * (1 - eInOut(e / 1.8));
  cv.style.transform = z > 1.0005 || k > .1 ? `translate(${(Math.sin(e * 90) * k).toFixed(1)}px, ${(Math.cos(e * 77) * k).toFixed(1)}px) scale(${(z + k * .004).toFixed(4)})` : "";
}
// ===== warp: clicking the planet flies you into it =====
// rings of light ripple out of the planet, the stars stretch into streaks radiating from it, and the whole view
// accelerates toward it (CSS zoom on the canvas, origin on the planet); index.html flashes and navigates at the end
let warpT = -1, warp0 = 0, warpC = null; // driven by the wall clock, so it always finishes before index.html navigates
export function warp() { if (!planetAt) return; food.length = 0; warpT = 0; warp0 = performance.now(); warpC = [planetAt.x / PX, planetAt.y / PX]; cv.style.transformOrigin = `${planetAt.x}px ${planetAt.y}px`; }
export function unwarp() { warpT = -1; cv.style.transform = ""; }
function drawWarp(t) {
  const [cx, cy] = warpC, D = Math.max(W, H);
  for (const [d0, c] of [[0, [255, 200, 120]], [.16, [255, 150, 80]], [.32, [120, 210, 255]]]) { // ripples
    const q = t - d0; if (q <= 0) continue;
    const rr = eOutCubic(q / 1) * D * .7, fade = Math.max(0, 1 - q / 1), th = 2 + q * 5;
    if (fade > 0) for (let a = 0; a < 6.283; a += .7 / Math.max(rr, 6)) for (let w = 0; w < th; w++) {
      const x = cx + Math.cos(a) * (rr - w) | 0, y = cy + Math.sin(a) * (rr - w) | 0, g = fade * (1 - w / th);
      if (g > BAYER[(y & 3) * 4 + (x & 3)] / 40 + .3) addPx(x, y, c[0] * g, c[1] * g, c[2] * g);
    }
  }
  const k = clamp((t - .25) / 1.15, 0, 1), sp = k * k * k;            // streaks: slow to start, then hyperspace
  if (sp > 0) for (const s of stars) {
    let dx = s.x - cx, dy = s.y - cy; const dist = Math.hypot(dx, dy) || 1; dx /= dist; dy /= dist;
    const x0 = s.x + dx * dist * sp * .9, y0 = s.y + dy * dist * sp * .9, L = 2 + dist * sp * .8, [r, g, b] = s.c;
    for (let i = 0; i < L; i++) { const f = (1 - i / L) * (.5 + s.b); addPx(x0 - dx * i | 0, y0 - dy * i | 0, r * f, g * f, b * f); }
  }
  const z = 1 + 2.2 * eInCubic(clamp((t - .3) / 1.2, 0, 1));         // the view falls toward the planet
  cv.style.transform = `scale(${z.toFixed(4)})`;
}
const eInCubic = x => x * x * x;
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
  if (it < END) { it += rdt * IN; if (!hatched && it >= CRACK) hatch(); if (!launched && it >= SWIM) launch(); if (it >= END) document.documentElement.classList.remove("intro"); }
  const fk = hatched ? 1 : 0; // fish light comes on with the hatch
  stepFood(dt);
  for (const f of fish) { f.group.visible = outFish(f); if (outFish(f)) { update(f, dt); pose(f); } }
  renderer.render(scene, camera);
  fctx.clearRect(0, 0, W, H); fctx.imageSmoothingQuality = "high"; fctx.drawImage(glc, 0, 0, W, H);
  const fd = fctx.getImageData(0, 0, W, H).data;
  // fresh from the egg the betta still glows in the egg's colours (the silhouette you just watched), cooling to its own blue as the burst fades
  const hot = IN && it < SWIM && fish[0].burst > 0 ? ss(0, 1.2, fish[0].burst) : 0;
  if (hot) for (let i = 0; i < fd.length; i += 4) if (fd[i + 3]) {
    const o = hv((fd[i] * .3 + fd[i + 1] * .45 + fd[i + 2] * .25) / 255 * 1.6);
    fd[i] = lerp(fd[i], HEATL[o], hot); fd[i + 1] = lerp(fd[i + 1], HEATL[o + 1], hot); fd[i + 2] = lerp(fd[i + 2], HEATL[o + 2], hot);
  }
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
    const a = fd[i + 3] / 255 * .6 * fk; // more of the real rendered form, less wash, so fins and body read
    const r = buf[i] * (1 - a) + fd[i] * a + sb[j] * .4 + bl[j] * 1.15 + gsum[j] * .7;
    const g = buf[i + 1] * (1 - a) + fd[i + 1] * a + sb[j + 1] * .4 + bl[j + 1] * 1.15 + gsum[j + 1] * .7;
    const b = buf[i + 2] * (1 - a) + fd[i + 2] * a + sb[j + 2] * .4 + bl[j + 2] * 1.15 + gsum[j + 2] * .7;
    // heavier, shimmering dither wherever fish light falls -> soft, ethereal forms
    const glow = (bl[j] + bl[j + 1] + bl[j + 2] + gsum[j] + gsum[j + 1] + gsum[j + 2]) / 765 + a * .4;
    const amp = 1 + clamp(glow * 3, 0, 1.2);
    const o = BAYER[(y & 3) * 4 + ((x + (amp > 1.8 ? sparkle : 0)) & 3)] * amp;
    const p = PAL[LUT[(clamp(r + o, 0, 255) >> 3) << 10 | (clamp(g + o, 0, 255) >> 3) << 5 | (clamp(b + o, 0, 255) >> 3)]];
    buf[i] = p[0]; buf[i + 1] = p[1]; buf[i + 2] = p[2];
  }
  if (warpT >= 0) { warpT = (performance.now() - warp0) / 1000; drawWarp(warpT); }
  drawFood(clock);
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
