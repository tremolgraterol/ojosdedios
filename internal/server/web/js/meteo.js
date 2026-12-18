// meteo.js — capa METEO (premium): CAMPO CONTINUO global + local.
// Open-Meteo acepta grillas en UNA request (latitude=a,b&longitude=x,y)
// → fetch único por grilla, sin key, CORS abierto.
// marine-api devuelve null sobre tierra → sea=false, sin campo de ola ahí.
//
// Dos grillas:
//   world 32×16 fija (-180..180 × -65..78) → el campo SIEMPRE cubre el
//     globo a zoom bajo, sin necesidad de mover el mapa (refresh 30min)
//   local 12×9 sobre bounds+15% → detalle fino siguiendo el viewport
// Render: interpolación bilineal → canvas → deck.BitmapLayer (campo suave).
// Click en cualquier punto → muestra interpolada, no hacen falta iconos.
import { state, visible } from "./state.js";
import { toast } from "./util.js";

const MARGIN = 0.15;           // margen local: pan corto no descubre zonas sin datos
const PX = 14;                 // px de canvas por celda de grilla (resolución)
const BLUR_R = 50;             // radio del blur (~3.5 celdas) — campo fundido
const LOCAL_MIN_MS = 20e3;     // throttle ante pan/zoom frenético
const LOCAL_TTL_MS = 10 * 60e3;
const WORLD_TTL_MS = 30 * 60e3;
const WORLD_BBOX = [-180, -65, 180, 78];

let fetching = false, debounce = null;

// grilla cartesiana uniforme sobre un bbox → array plano j*nx+i (j = lat)
function makeGrid(nx, ny, bbox) {
  const [w, s, e, n] = bbox;
  const pts = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    pts.push({
      lon: w + (e - w) * i / (nx - 1),
      lat: s + (n - s) * j / (ny - 1),
    });
  }
  return { nx, ny, bbox, pts, at: 0, field: null, seaField: null };
}

/* ---------- fetch de UNA grilla ---------- */

async function fetchGrid(g) {
  const lats = g.pts.map(p => p.lat.toFixed(2)).join(",");
  const lons = g.pts.map(p => p.lon.toFixed(2)).join(",");
  const [wx, ma] = await Promise.all([
    fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
      `&current=temperature_2m,relative_humidity_2m,surface_pressure,` +
      `wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kn`)
      .then(r => r.json()).catch(() => null),
    fetch(`https://marine-api.open-meteo.com/v1/marine?latitude=${lats}&longitude=${lons}` +
      `&current=wave_height,wave_direction,wave_period,swell_wave_height,` +
      `ocean_current_velocity,ocean_current_direction`)
      .then(r => r.json()).catch(() => null),
  ]);
  if (!Array.isArray(wx)) return false;
  const marine = Array.isArray(ma) ? ma : [];
  g.pts = g.pts.map((p, i) => {
    const c = wx[i]?.current || {}, m = marine[i]?.current || {};
    const wdir = (c.wind_direction_10m ?? 0) * Math.PI / 180;
    return {
      ...p,
      wspd: c.wind_speed_10m ?? 0, wdir: c.wind_direction_10m ?? 0,
      u: (c.wind_speed_10m ?? 0) * Math.sin(wdir),  // componentes → interpola bien
      v: (c.wind_speed_10m ?? 0) * Math.cos(wdir),  // (los ángulos envuelven)
      gust: c.wind_gusts_10m ?? 0, temp: c.temperature_2m,
      rh: c.relative_humidity_2m, pres: c.surface_pressure,
      waveH: m.wave_height, waveDir: m.wave_direction, wavePer: m.wave_period,
      swell: m.swell_wave_height,
      curV: m.ocean_current_velocity != null ? m.ocean_current_velocity * 1.94384 : null, // m/s→kn
      curDir: m.ocean_current_direction,
      sea: m.wave_height != null,
    };
  });
  g.field = paintField(g, v => windRGBA(v), p => p.wspd, BLUR_R);
  // mar: blur menor — la ola no debe sangrar decenas de grados sobre tierra
  g.seaField = paintField(g, v => waveRGBA(v), p => p.sea ? p.waveH : null, BLUR_R * 0.6);
  g.at = Date.now();
  return true;
}

/* ---------- interpolación bilineal de una grilla ---------- */

// fr=0..1 (sur→norte), fc=0..1 (oeste→este)
function bilinear(g, fn, fc, fr) {
  const x = Math.min(Math.max(fc * (g.nx - 1), 0), g.nx - 1);
  const y = Math.min(Math.max(fr * (g.ny - 1), 0), g.ny - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, g.nx - 1), y1 = Math.min(y0 + 1, g.ny - 1);
  const dx = x - x0, dy = y - y0;
  const val = (i, j) => fn(g.pts[j * g.nx + i]);
  const a = val(x0, y0), b = val(x1, y0), c = val(x0, y1), d = val(x1, y1);
  if (a == null || b == null || c == null || d == null) return null;
  return a * (1 - dx) * (1 - dy) + b * dx * (1 - dy) + c * (1 - dx) * dy + d * dx * dy;
}

// muestra interpolada en un lon/lat real: primero la grilla LOCAL (fina),
// si el punto cae fuera → la grilla MUNDIAL (siempre hay cobertura).
function sampleMeteo(lon, lat) {
  for (const g of [state.meteo.local, state.meteo.world]) {
    const s = sampleGrid(g, lon, lat);
    if (s) return s;
  }
  return null;
}

function sampleGrid(g, lon, lat) {
  if (!g || !g.pts.length || !g.at) return null;
  const [w, s, e, n] = g.bbox;
  const fc = (lon - w) / (e - w), fr = (lat - s) / (n - s);
  if (fc < 0 || fc > 1 || fr < 0 || fr > 1) return null;
  const u = bilinear(g, p => p.u, fc, fr), v = bilinear(g, p => p.v, fc, fr);
  if (u == null) return null;
  const wspd = Math.hypot(u, v);
  const wdir = (Math.atan2(u, v) * 180 / Math.PI + 360) % 360; // meteo: de dónde viene
  const sea = bilinear(g, p => p.sea ? 1 : 0, fc, fr) > 0.75; // mar si 3+ nodos son mar
  return {
    lon, lat, wspd, wdir,
    gust: bilinear(g, p => p.gust, fc, fr),
    temp: bilinear(g, p => p.temp, fc, fr),
    rh: bilinear(g, p => p.rh, fc, fr),
    pres: bilinear(g, p => p.pres, fc, fr),
    sea,
    waveH: sea ? bilinear(g, p => p.waveH, fc, fr) : null,
    waveDir: sea ? bilinear(g, p => p.waveDir, fc, fr) : null,
    wavePer: sea ? bilinear(g, p => p.wavePer, fc, fr) : null,
    swell: sea ? bilinear(g, p => p.swell, fc, fr) : null,
    curV: sea ? bilinear(g, p => p.curV, fc, fr) : null,
    curDir: sea ? bilinear(g, p => p.curDir, fc, fr) : null,
  };
}

/* ---------- rampas de color ---------- */

function lerpC(c1, c2, t) {
  return [c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t,
          c1[2] + (c2[2] - c1[2]) * t, c1[3] + (c2[3] - c1[3]) * t];
}
const WIND_STOPS = [ // kn → rgba — calma/moderado casi invisible (mapa legible);
  // el tinte entra cuando el viento es interesante (estilo Windy)
  [0,   [0, 0, 0, 0]],       [10,  [60, 190, 255, 9]],
  [18,  [0, 229, 255, 20]],  [26,  [255, 213, 74, 34]],
  [36,  [255, 154, 60, 46]], [50,  [255, 77, 77, 58]],
];
function ramp(stops, v) {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const t = (v - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
      return lerpC(stops[i - 1][1], stops[i][1], t);
    }
  }
  return stops[stops.length - 1][1];
}
const windRGBA = kn => ramp(WIND_STOPS, kn);
const WAVE_STOPS = [ // m → rgba azul marino — mar de leva casi invisible
  [0,   [0, 0, 0, 0]],      [0.8, [30, 120, 200, 12]],
  [1.8, [40, 160, 235, 24]],[3,   [60, 200, 255, 36]],
  [5,   [120, 230, 255, 52]],
];
const waveRGBA = m => ramp(WAVE_STOPS, m);

/* ---------- canvas del campo: bilineal por pixel + blur gaussiano ----------
   El bilineal deja aristas C0 en cada celda → contorno "cuadriculado".
   Se pinta en espacio premultiplicado y se aplica box blur separable
   (3 pasadas ≈ gaussiano): el campo queda continuo y suave, sin pixel. */

function paintField(g, colorFn, valFn, blurR) {
  const w = g.nx * PX, h = g.ny * PX;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d");
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const fr = 1 - y / (h - 1); // canvas y=0 arriba = latN
    for (let x = 0; x < w; x++) {
      const val = bilinear(g, valFn, x / (w - 1), fr);
      const o = (y * w + x) * 4;
      if (val == null) continue;
      const [r, g2, b, a] = colorFn(val);
      img.data[o] = r * a / 255;      // premultiplicado: el blur no sangra
      img.data[o + 1] = g2 * a / 255; // negro desde zonas transparentes
      img.data[o + 2] = b * a / 255;
      img.data[o + 3] = a;
    }
  }
  blurRGBA(img.data, w, h, blurR);
  // des-premultiplica + feather en los bordes del bbox (desvanecen suave).
  // El blur sangra alpha hacia zonas sin datos → al des-premultiplicar
  // salen píxeles casi negros (bloques oscuros). Se RECORTA el halo:
  // alpha bajo el umbral muere; el campo real (a≥18) conserva borde suave.
  const fx = Math.max(4, w * 0.08), fy = Math.max(4, h * 0.08);
  for (let y = 0; y < h; y++) {
    const ey = Math.min(y, h - 1 - y) / fy;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, a = img.data[o + 3];
      if (a < 6) { img.data[o + 3] = 0; continue; }
      img.data[o] = img.data[o] * 255 / a;
      img.data[o + 1] = img.data[o + 1] * 255 / a;
      img.data[o + 2] = img.data[o + 2] * 255 / a;
      img.data[o + 3] = a * Math.min(1, Math.min(x, w - 1 - x) / fx, ey);
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

// box blur separable ×3 pasadas — aproximación gaussiana sobre RGBA.
// src puede ser Uint8ClampedArray o Float32Array; dst recibe el resultado.
function blurRGBA(d, w, h, r) {
  const tmp = new Float32Array(d.length);
  for (let p = 0; p < 3; p++) {
    blurLine(d, tmp, w, h, r, true);   // horizontal
    blurLine(tmp, d, w, h, r, false);  // vertical
  }
}

function blurLine(src, dst, w, h, r, horiz) {
  const win = 2 * r + 1;
  const lines = horiz ? h : w, len = horiz ? w : h;
  // píxel (i,j): horizontal fila j · vertical columna j — mismo índice i*w+j
  const at = (j, i, c) => src[(horiz ? j * w + i : i * w + j) * 4 + c];
  for (let j = 0; j < lines; j++) {
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let i = -r; i <= r; i++) {
      const k = Math.min(Math.max(i, 0), len - 1); // clamp en bordes
      s0 += at(j, k, 0); s1 += at(j, k, 1); s2 += at(j, k, 2); s3 += at(j, k, 3);
    }
    for (let i = 0; i < len; i++) {
      const o = (horiz ? j * w + i : i * w + j) * 4;
      dst[o] = s0 / win; dst[o + 1] = s1 / win;
      dst[o + 2] = s2 / win; dst[o + 3] = s3 / win;
      const add = Math.min(i + r + 1, len - 1), sub = Math.max(i - r, 0);
      s0 += at(j, add, 0) - at(j, sub, 0); s1 += at(j, add, 1) - at(j, sub, 1);
      s2 += at(j, add, 2) - at(j, sub, 2); s3 += at(j, add, 3) - at(j, sub, 3);
    }
  }
}

/* ---------- ciclo de actualización ---------- */

async function syncMeteo(forceWorld) {
  if (!(visible.meteo || visible.parts) || !state.authed || !state.mapReady) return;
  if (fetching) return;
  fetching = true;
  try {
    const M = state.meteo;
    // mundial: siempre fresco en background — cubre el globo sin interactuar
    if (forceWorld || !M.world || Date.now() - (M.world?.at || 0) > WORLD_TTL_MS) {
      if (!M.world) M.world = makeGrid(32, 16, WORLD_BBOX);
      await fetchGrid(M.world); // si falla, conserva el campo previo
    }
    // local: sobre bounds+15% (detalle fino donde se mira).
    // A zoom mundial sus celdas serian mas gruesas que las de la grilla
    // global → se desactiva; el campo mundial cubre esa escala.
    const b = state.map.getBounds();
    const span = b.getEast() - b.getWest();
    if (span > 130) {
      M.local = null;
    } else if (!M.local || Date.now() - M.local.at > LOCAL_MIN_MS) {
      const w = b.getWest(), e = b.getEast(), s = b.getSouth(), n = b.getNorth();
      const pad = span * MARGIN;
      M.local = makeGrid(12, 9, [
        Math.max(w - pad, -180), s - (n - s) * MARGIN,
        Math.min(e + pad, 180), n + (n - s) * MARGIN]);
      const ok = await fetchGrid(M.local);
      if (!ok && M.world?.at) M.local = null; // fallback mundial
    }
    // actualiza aliases que usa el render (local fino si existe)
    M.pts = (M.local || M.world)?.pts || [];
    M.at = Math.max(M.local?.at || 0, M.world?.at || 0);
  } finally { fetching = false; }
}

function initMeteo() {
  // muestreo perezoso: solo al terminar de mover el mapa
  state.map.on("moveend", () => {
    if (!(visible.meteo || visible.parts) || !state.authed) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => syncMeteo(false), 800);
  });
  setInterval(() => syncMeteo(false), LOCAL_TTL_MS);
  // logout → la capa premium se apaga sola (la fila desaparece del panel)
  window.addEventListener("ojo:auth", e => {
    if (!e.detail.authed) {
      visible.meteo = false;
      setParticles(false);
      state.meteo = { pts: [], at: 0, world: null, local: null };
    }
  });
}

/* ---------- viento ~ partículas advectadas por el campo u/v ----------
   Canvas overlay sobre #map2d: cada partícula vive en lon/lat, se mueve
   hacia donde VA el viento (−u,−v — meteo reporta "de dónde viene"),
   y dibuja un streak en pantalla. Trails vía destination-out fade;
   el canvas se limpia en cada movimiento del mapa. */
const P = { on: false, cv: null, ctx: null, parts: [], raf: 0, w: 0, h: 0, t: 0 };
const P_COUNT = 700, P_AGE = 90, P_SPEED = 2.6; // ×real — el flujo se siente

function partSize() {
  const box = document.getElementById("map2d");
  if (!P.cv || !box) return;
  P.w = P.cv.width = box.clientWidth;
  P.h = P.cv.height = box.clientHeight;
}

function partInit() {
  const box = document.getElementById("map2d");
  if (!box || P.cv) return;
  P.cv = document.createElement("canvas");
  P.cv.id = "fx-particles";
  box.appendChild(P.cv);
  P.ctx = P.cv.getContext("2d");
  // el trail vive en espacio de pantalla → pan/zoom lo invalida: limpiar
  state.map.on("move", () => { if (P.ctx) P.ctx.clearRect(0, 0, P.w, P.h); });
  state.map.on("resize", partSize);
}

function spawn(q) {
  const g = state.meteo.local || state.meteo.world;
  if (!g) return;
  const [w, s, e, n] = g.bbox;
  q.lon = w + Math.random() * (e - w);
  q.lat = s + Math.random() * (n - s);
  q.age = Math.random() * P_AGE | 0;
}

function windAt(g, lon, lat) {
  const [w, s, e, n] = g.bbox;
  const fc = (lon - w) / (e - w), fr = (lat - s) / (n - s);
  if (fc < 0 || fc > 1 || fr < 0 || fr > 1) return null;
  const u = bilinear(g, p => p.u, fc, fr), v = bilinear(g, p => p.v, fc, fr);
  return u == null ? null : [u, v];
}

// color del streak por velocidad — más brillante que la rampa de campo
function partColor(kn) {
  return kn < 8 ? "rgba(140,210,255,0.42)" : kn < 16 ? "rgba(0,229,255,0.62)"
    : kn < 25 ? "rgba(255,213,74,0.72)" : kn < 33 ? "rgba(255,154,60,0.8)"
    : "rgba(255,77,77,0.85)";
}

function partTick(t) {
  P.raf = requestAnimationFrame(partTick);
  if (!P.on || !state.map || state.is3d) { P.t = t; return; }
  const ctx = P.ctx;
  partSize();
  const g = state.meteo.local || state.meteo.world;
  if (!g || !g.at) { ctx.clearRect(0, 0, P.w, P.h); return; }
  if (!P.parts.length)
    for (let i = 0; i < P_COUNT; i++) { const q = {}; spawn(q); P.parts.push(q); }
  const dt = Math.min(50, t - (P.t || t)) / 1000; P.t = t;
  // kn → °/s (≈0.514 m/s; 1°lat=111.32km) ×P_SPEED liveliness
  const kLat = 0.5144 * P_SPEED / 111320 * dt;
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "rgba(0,0,0,0.09)";
  ctx.fillRect(0, 0, P.w, P.h);
  ctx.globalCompositeOperation = "source-over";
  ctx.lineWidth = 1.1; ctx.lineCap = "round";
  for (const q of P.parts) {
    const wv = windAt(g, q.lon, q.lat);
    if (!wv || ++q.age > P_AGE) { spawn(q); continue; }
    const [u, v] = wv, sp = Math.hypot(u, v);
    if (sp < 1.2) { spawn(q); continue; } // calma → nace en otro sitio
    const a = state.map.project([q.lon, q.lat]);
    q.lon -= u * kLat / Math.cos(q.lat * Math.PI / 180); // −u,−v: hacia
    q.lat -= v * kLat;                                   // donde sopla
    const b = state.map.project([q.lon, q.lat]);
    ctx.strokeStyle = partColor(sp);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
}

function setParticles(on) {
  visible.parts = on;
  P.on = on;
  if (on) {
    if (!P.cv) partInit();
    partSize();
    if (!P.raf) P.raf = requestAnimationFrame(partTick);
  } else if (P.ctx) P.ctx.clearRect(0, 0, P.w, P.h);
}

export { initMeteo, syncMeteo, sampleMeteo, setParticles };
