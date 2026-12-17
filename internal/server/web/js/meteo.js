// meteo.js — capa METEO (premium): CAMPO CONTINUO global + local.
// Open-Meteo acepta grillas en UNA request (latitude=a,b&longitude=x,y)
// → fetch único por grilla, sin key, CORS abierto.
// marine-api devuelve null sobre tierra → sea=false, sin campo de ola ahí.
//
// Dos grillas:
//   world 24×12 fija (-180..180 × -65..78) → el campo SIEMPRE cubre el
//     globo a zoom bajo, sin necesidad de mover el mapa (refresh 30min)
//   local 12×9 sobre bounds+15% → detalle fino siguiendo el viewport
// Render: interpolación bilineal → canvas → deck.BitmapLayer (campo suave).
// Click en cualquier punto → muestra interpolada, no hacen falta iconos.
import { state, visible } from "./state.js";
import { toast } from "./util.js";

const MARGIN = 0.15;           // margen local: pan corto no descubre zonas sin datos
const PX = 12;                 // px de canvas por celda de grilla (suavidad)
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
  g.field = paintField(g, v => windRGBA(v), p => p.wspd);
  g.seaField = paintField(g, v => waveRGBA(v), p => p.sea ? p.waveH : null);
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
const WIND_STOPS = [ // kn → rgba (transparente en calma → rojo en temporal)
  [0,   [0, 0, 0, 0]],       [8,   [60, 190, 255, 30]],
  [16,  [0, 229, 255, 46]],  [25,  [255, 213, 74, 58]],
  [33,  [255, 154, 60, 70]], [50,  [255, 77, 77, 85]],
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
const WAVE_STOPS = [ // m → rgba azul marino
  [0,   [0, 0, 0, 0]],      [0.5, [30, 120, 200, 28]],
  [1.5, [40, 160, 235, 42]],[3,   [60, 200, 255, 56]],
  [5,   [120, 230, 255, 72]],
];
const waveRGBA = m => ramp(WAVE_STOPS, m);

/* ---------- canvas del campo: 1 px por celda×PX, bilineal por pixel ---------- */

function paintField(g, colorFn, valFn) {
  const w = g.nx * PX, h = g.ny * PX;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d");
  const img = ctx.createImageData(w, h);
  // feather: los bordes se desvanecen → no hay rectángulo duro
  const fx = Math.max(4, w * 0.10), fy = Math.max(4, h * 0.10);
  for (let y = 0; y < h; y++) {
    const fr = 1 - y / (h - 1); // canvas y=0 arriba = latN
    const ey = Math.min(y, h - 1 - y) / fy;
    for (let x = 0; x < w; x++) {
      const fc = x / (w - 1);
      const val = bilinear(g, valFn, fc, fr);
      const o = (y * w + x) * 4;
      if (val == null) continue;
      const [r, g2, b, a] = colorFn(val);
      const feather = Math.min(1, Math.min(x, w - 1 - x) / fx, ey);
      img.data[o] = r; img.data[o + 1] = g2; img.data[o + 2] = b;
      img.data[o + 3] = a * feather;
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

/* ---------- ciclo de actualización ---------- */

async function syncMeteo(forceWorld) {
  if (!visible.meteo || !state.authed || !state.mapReady) return;
  if (fetching) return;
  fetching = true;
  try {
    const M = state.meteo;
    // mundial: siempre fresco en background — cubre el globo sin interactuar
    if (forceWorld || !M.world || Date.now() - (M.world?.at || 0) > WORLD_TTL_MS) {
      if (!M.world) M.world = makeGrid(24, 12, WORLD_BBOX);
      await fetchGrid(M.world); // si falla, conserva el campo previo
    }
    // local: sobre bounds+15% (detalle fino donde se mira)
    const b = state.map.getBounds();
    const span = b.getEast() - b.getWest();
    if (!M.local || Date.now() - M.local.at > LOCAL_MIN_MS) {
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
    if (!visible.meteo || !state.authed) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => syncMeteo(false), 800);
  });
  setInterval(() => syncMeteo(false), LOCAL_TTL_MS);
  // logout → la capa premium se apaga sola (la fila desaparece del panel)
  window.addEventListener("ojo:auth", e => {
    if (!e.detail.authed) {
      visible.meteo = false;
      state.meteo = { pts: [], at: 0, world: null, local: null };
    }
  });
}

export { initMeteo, syncMeteo, sampleMeteo };
