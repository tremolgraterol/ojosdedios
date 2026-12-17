// meteo.js — capa METEO (premium): viento/humedad + estado del mar.
// Open-Meteo acepta grillas en UNA request (latitude=a,b&longitude=x,y)
// → 2 fetches cubren todo el viewport, sin key, CORS abierto.
// marine-api devuelve null sobre tierra → sea=false, sin anillos de ola.
import { state, visible } from "./state.js";
import { toast } from "./util.js";

const NX = 7, NY = 5;          // grilla ~35 puntos por viewport
const REFRESH_MS = 10 * 60e3;  // el pronóstico horario no cambia más rápido
const MIN_FETCH_MS = 20e3;     // throttle duro ante pan/zoom frenético

let fetching = false, debounce = null;

// --- fetch de la grilla sobre los bounds actuales ---
async function syncMeteo() {
  if (!visible.meteo || !state.authed || !state.mapReady) return;
  if (fetching || Date.now() - state.meteo.at < MIN_FETCH_MS) return;
  fetching = true;
  try {
    const b = state.map.getBounds();
    const pts = [];
    for (let i = 0; i < NX; i++) for (let j = 0; j < NY; j++) {
      pts.push({
        lon: b.getWest() + (b.getEast() - b.getWest()) * (i + 0.5) / NX,
        lat: b.getSouth() + (b.getNorth() - b.getSouth()) * (j + 0.5) / NY,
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
      return {
        ...p,
        wspd: c.wind_speed_10m ?? 0, wdir: c.wind_direction_10m ?? 0,
        gust: c.wind_gusts_10m ?? 0, temp: c.temperature_2m,
        rh: c.relative_humidity_2m, pres: c.surface_pressure,
        waveH: m.wave_height, waveDir: m.wave_direction, wavePer: m.wave_period,
        swell: m.swell_wave_height,
        curV: m.ocean_current_velocity != null ? m.ocean_current_velocity * 1.94384 : null, // m/s→kn
        curDir: m.ocean_current_direction,
        sea: m.wave_height != null,
      };
    });
    state.meteo.at = Date.now();
  } finally { fetching = false; }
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
    }
  });
}

export { initMeteo, syncMeteo };
