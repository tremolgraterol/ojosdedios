// meteo.js — capa METEO (premium): CAMPO CONTINUO de viento + estado del mar.
// Open-Meteo acepta grillas en UNA request (latitude=a,b&longitude=x,y)
// → 2 fetches cubren el viewport+margen, sin key, CORS abierto.
// marine-api devuelve null sobre tierra → sea=false, sin campo de ola.
// Render: interpolación bilineal → canvas → deck.BitmapLayer (campo suave);
// las flechas quedan solo como referencia de dirección a zoom alto.
// Click en cualquier punto → muestra interpolada, no hacen falta iconos.
import { state, visible } from "./state.js";
import { toast } from "./util.js";

const NX = 12, NY = 9;          // grilla ~108 puntos sobre bounds+15% margen
const MARGIN = 0.15;            // margen: pan corto no descubre zonas sin datos
const REFRESH_MS = 10 * 60e3;   // el pronóstico horario no cambia más rápido
const MIN_FETCH_MS = 20e3;      // throttle duro ante pan/zoom frenético
const PX = 12;                  // px de canvas por celda de grilla (suavidad)

let fetching = false, debounce = null;

// --- fetch de la grilla sobre bounds+15% ---
async function syncMeteo() {
  if (!visible.meteo || !state.authed || !state.mapReady) return;
  if (fetching || Date.now() - state.meteo.at < MIN_FETCH_MS) return;
  fetching = true;
  try {
    const b = state.map.getBounds();
    const w = b.getWest(), e = b.getEast(), s = b.getSouth(), n = b.getNorth();
    const lonW = w - (e - w) * MARGIN, lonE = e + (e - w) * MARGIN;
    const latS = s - (n - s) * MARGIN, latN = n + (n - s) * MARGIN;
    const pts = [];
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      pts.push({
        lon: lonW + (lonE - lonW) * i / (NX - 1),
        lat: latS + (latN - latS) * j / (NY - 1),
      });
    }
    const lats = pts.map(p => p.lat.toFixed(2)).join(",");
    const lons = pts.map(p => p.lon.toFixed(2)).join(",");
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
    if (!Array.isArray(wx)) { toast("meteo: forecast sin datos"); return; }
    const marine = Array.isArray(ma) ? ma : [];
    state.meteo.pts = pts.map((p, i) => {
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
    state.meteo.bbox = [lonW, latS, lonE, latN];
    state.meteo.field = paintField(v => windRGBA(v), p => p.wspd);
    state.meteo.seaField = paintField(v => waveRGBA(v), p => p.sea ? p.waveH : null);
    state.meteo.at = Date.now();
  } finally { fetching = false; }
}

/* ---------- interpolación bilineal de la grilla ---------- */

// pts están en orden j*NX+i (fila j = lat). fr=0..1 filas, fc=0..1 cols.
function bilinear(fn, fc, fr) {
  const x = Math.min(Math.max(fc * (NX - 1), 0), NX - 1);
  const y = Math.min(Math.max(fr * (NY - 1), 0), NY - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, NX - 1), y1 = Math.min(y0 + 1, NY - 1);
  const dx = x - x0, dy = y - y0;
  const g = (i, j) => fn(state.meteo.pts[j * NX + i]);
  const a = g(x0, y0), b = g(x1, y0), c = g(x0, y1), d = g(x1, y1);
  if (a == null || b == null || c == null || d == null) return null;
  return a * (1 - dx) * (1 - dy) + b * dx * (1 - dy) + c * (1 - dx) * dy + d * dx * dy;
}

// valor interpolado en un lon/lat real (para el popup — datos en cualquier
// punto del campo, no solo en los nodos de grilla)
function sampleMeteo(lon, lat) {
  const bb = state.meteo.bbox;
  if (!bb || !state.meteo.pts.length) return null;
  const fc = (lon - bb[0]) / (bb[2] - bb[0]);
  const fr = (lat - bb[1]) / (bb[3] - bb[1]);
  if (fc < 0 || fc > 1 || fr < 0 || fr > 1) return null;
  const u = bilinear(p => p.u, fc, fr), v = bilinear(p => p.v, fc, fr);
  if (u == null) return null;
  const wspd = Math.hypot(u, v);
  const wdir = (Math.atan2(u, v) * 180 / Math.PI + 360) % 360; // meteo: de dónde viene
  const sea = bilinear(p => p.sea ? 1 : 0, fc, fr) > 0.75; // mar si 3+ nodos son mar
  return {
    lon, lat, wspd, wdir,
    gust: bilinear(p => p.gust, fc, fr),
    temp: bilinear(p => p.temp, fc, fr),
    rh: bilinear(p => p.rh, fc, fr),
    pres: bilinear(p => p.pres, fc, fr),
    sea,
    waveH: sea ? bilinear(p => p.waveH, fc, fr) : null,
    waveDir: sea ? bilinear(p => p.waveDir, fc, fr) : null,
    wavePer: sea ? bilinear(p => p.wavePer, fc, fr) : null,
    swell: sea ? bilinear(p => p.swell, fc, fr) : null,
    curV: sea ? bilinear(p => p.curV, fc, fr) : null,
    curDir: sea ? bilinear(p => p.curDir, fc, fr) : null,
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

function paintField(colorFn, valFn) {
  const w = NX * PX, h = NY * PX;
  const cv = document.createElement("canvas");
  cv.width = w; cv.height = h;
  const ctx = cv.getContext("2d");
  const img = ctx.createImageData(w, h);
  // feather: el margen (15% del bbox) desvanece el campo → no hay borde duro
  const fx = w * 0.16, fy = h * 0.16;
  for (let y = 0; y < h; y++) {
    const fr = 1 - y / (h - 1); // canvas y=0 arriba = latN
    const ey = Math.min(y, h - 1 - y) / fy;
    for (let x = 0; x < w; x++) {
      const fc = x / (w - 1);
      const val = bilinear(valFn, fc, fr);
      const o = (y * w + x) * 4;
      if (val == null) continue;
      const [r, g, b, a] = colorFn(val);
      const feather = Math.min(1, Math.min(x, w - 1 - x) / fx, ey);
      img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b;
      img.data[o + 3] = a * feather;
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

function initMeteo() {
  // muestreo perezoso: solo al terminar de mover el mapa
  state.map.on("moveend", () => {
    if (!visible.meteo || !state.authed) return;
    clearTimeout(debounce);
    debounce = setTimeout(syncMeteo, 800);
  });
  setInterval(syncMeteo, REFRESH_MS);
  // logout → la capa premium se apaga sola (la fila desaparece del panel)
  window.addEventListener("ojo:auth", e => {
    if (!e.detail.authed && (visible.meteo || state.meteo.pts.length)) {
      visible.meteo = false;
      state.meteo.pts = []; state.meteo.at = 0;
      state.meteo.field = state.meteo.seaField = null;
    }
  });
}

export { initMeteo, syncMeteo, sampleMeteo };
