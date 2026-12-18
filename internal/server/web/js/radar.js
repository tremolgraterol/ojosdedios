// radar.js — capa RADAR animada (premium): RainViewer tiles, sin key.
// El manifest trae frames del pasado (~2h/10min) + nowcast (~30min);
// cada frame = una source+layer raster de MapLibre, y el playhead cicla
// su visibilidad. Timeline en el dock AMBIENTE: ▶ / slider / hora UTC.
import { state, visible } from "./state.js";

const MANIFEST_URL = "https://api.rainviewer.com/public/weather-maps.json";
const COLOR = 2;            // esquema estándar radar (azul→rojo)
const FRAME_MS = 700;       // cadencia del play
const MANIFEST_TTL = 10 * 60e3;
// insertamos antes de los rastros → radar queda sobre el basemap pero
// debajo de trails, marcadores, tracks y campos meteo.
const BEFORE = "trails-sea";

const R = { host: "", frames: [], idx: 0, timer: null, built: false, at: 0 };

async function fetchManifest() {
  if (R.at && Date.now() - R.at < MANIFEST_TTL && R.frames.length) return true;
  try {
    const d = await fetch(MANIFEST_URL).then(r => r.json());
    const frames = [...(d.radar?.past || []), ...(d.radar?.nowcast || [])];
    if (!frames.length) return false;
    R.host = d.host;
    R.frames = frames;
    R.at = Date.now();
    return true;
  } catch { return false; }
}

function tileURL(path) {
  // el CDN de tiles no manda CORS → proxy propio (mismo origen).
  // tiles de 512: 4× menos requests — el CDN rate-limita por burst.
  return [`/api/radar${path}/512/{z}/{x}/{y}/${COLOR}/1_1.png`];
}

// una layer raster por frame — barato: comparten tiles ya cacheadas
function buildLayers() {
  if (R.built || !state.mapReady) return;
  R.frames.forEach((f, i) => {
    const sid = `radar-src-${i}`, lid = `radar-ly-${i}`;
    if (state.map.getSource(sid)) return;
    state.map.addSource(sid, {
      type: "raster", tiles: tileURL(f.path), tileSize: 512,
      attribution: "Weather data by RainViewer",
    });
    state.map.addLayer({
      id: lid, type: "raster", source: sid,
      layout: { visibility: "none" },
      paint: { "raster-opacity": 0.75, "raster-fade-duration": 0 },
    }, BEFORE);
  });
  R.built = true;
}

function setFrame(i) {
  if (!R.built) return;
  const n = R.frames.length;
  R.idx = ((i % n) + n) % n;
  R.frames.forEach((_, j) => {
    const lid = `radar-ly-${j}`;
    if (state.map.getLayer(lid)) {
      state.map.setLayoutProperty(lid, "visibility", j === R.idx ? "visible" : "none");
    }
  });
  syncTimelineUI();
}

function play() {
  if (R.timer) return;
  R.timer = setInterval(() => setFrame(R.idx + 1), FRAME_MS);
  syncPlayBtn();
}
function pause() {
  clearInterval(R.timer); R.timer = null;
  syncPlayBtn();
}

function teardown() {
  pause();
  if (!R.built) return;
  R.frames.forEach((_, j) => {
    const lid = `radar-ly-${j}`, sid = `radar-src-${j}`;
    if (state.map.getLayer(lid)) state.map.removeLayer(lid);
    if (state.map.getSource(sid)) state.map.removeSource(sid);
  });
  R.built = false;
}

/* ---------- timeline UI (dock AMBIENTE) ---------- */

function fmtTime(t) {
  const d = new Date(t * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}Z`;
}

function syncTimelineUI() {
  const tl = document.getElementById("radar-tl");
  if (!tl) return;
  tl.style.display = visible.radar ? "" : "none";
  const rng = document.getElementById("rt-range"), lbl = document.getElementById("rt-label");
  if (rng && rng.max != String(R.frames.length - 1)) {
    rng.max = String(Math.max(R.frames.length - 1, 0));
  }
  if (rng) rng.value = String(R.idx);
  if (lbl && R.frames[R.idx]) lbl.textContent = fmtTime(R.frames[R.idx].time);
}

function syncPlayBtn() {
  const b = document.getElementById("rt-play");
  if (!b) return;
  b.innerHTML = `<i data-lucide="${R.timer ? "pause" : "play"}"></i>`;
  window.lucide?.createIcons?.();
}

function wireTimeline() {
  const b = document.getElementById("rt-play"), rng = document.getElementById("rt-range");
  if (b && !b._w) { b._w = 1; b.addEventListener("click", () => R.timer ? pause() : play()); }
  if (rng && !rng._w) {
    rng._w = 1;
    rng.addEventListener("input", () => { pause(); setFrame(+rng.value); });
  }
}

/* ---------- toggle ---------- */

async function syncRadar() {
  if (!visible.radar || !state.authed || !state.mapReady) {
    if (!visible.radar) { teardown(); syncTimelineUI(); }
    return;
  }
  if (!await fetchManifest()) { toast("radar: sin datos"); visible.radar = false; return; }
  buildLayers();
  wireTimeline();
  setFrame(R.frames.length - 1); // arranca en el frame más reciente
  play();
  syncTimelineUI();
}

function initRadar() {
  // frames nuevos cada ~10min mientras esté activo
  setInterval(async () => {
    if (!visible.radar || !R.built) return;
    const oldN = R.frames.length;
    if (!await fetchManifest()) return;
    if (R.frames.length !== oldN) { /* frames rotan — rebuild liviano */
      teardown(); buildLayers(); setFrame(R.frames.length - 1);
    }
  }, 60e3);
  window.addEventListener("ojo:auth", e => {
    if (!e.detail.authed) { visible.radar = false; teardown(); }
  });
}

export { initRadar, syncRadar };
