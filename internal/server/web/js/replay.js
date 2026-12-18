// replay.js — modo histórico (premium): slider temporal + play.
// Durante replay el mapa muestra /api/replay?at=<t>, NO telemetría live:
// los eventos WS de tracks se ignoran y los trails live se ocultan —
// mostrar rastros de "ahora" sobre posiciones del pasado sería mentir.
import { state, enrich } from "./state.js";
import { render2D } from "./map2d.js";
import { refreshTrails } from "./net.js";
import { toast } from "./util.js";

const SPAN_MS = 3 * 3600e3;   // ventana del slider: 3h hacia atrás
const PLAY_STEP_MS = 60e3;    // 1s real = 1min de replay (60×)

let baseT = 0;     // "ahora" capturado al abrir — el rango es [baseT-SPAN, baseT]
let playing = null;
let debounce = null;

const $ = id => document.getElementById(id);

function fmt(t) {
  return new Date(t).toLocaleString("es-VE", {
    day: "2-digit", month: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

// slider 0..1000 → timestamp en [baseT-SPAN .. baseT]
function sliderToTs() {
  return baseT - SPAN_MS + (Number($("rp-slider").value) / 1000) * SPAN_MS;
}

async function fetchFrame() {
  const at = state.replayAt;
  $("rp-time").textContent = fmt(at);
  let fc;
  try {
    const r = await fetch(`/api/replay?at=${at}&span_m=${SPAN_MS / 60000}`);
    if (!r.ok) {
      toast(`replay: HTTP ${r.status}`);
      stopPlay();
      return;
    }
    fc = await r.json();
  } catch {
    toast("replay: sin conexión");
    stopPlay();
    return;
  }
  const tracks = new Map();
  for (const f of fc.features || []) {
    enrich(f);
    tracks.set(f.properties.id, f);
  }
  state.tracks = tracks;
  state.dirtyT = state.dirty3D = true;
  render2D();
}


// play/pause como icono lucide (el botón arranca con <i data-lucide=play>)
function setPlayIcon(playingNow) {
  $("rp-play").innerHTML = `<i data-lucide="${playingNow ? "pause" : "play"}"></i>`;
  window.lucide?.createIcons?.();
}

function stopPlay() {
  if (playing) { clearInterval(playing); playing = null; }
  setPlayIcon(false);
}

function open() {
  state.replaying = true;
  baseT = Date.now();
  state.replayAt = baseT;
  // ocultar trails live: son posiciones de "ahora", no del instante replay
  state.trails = new Map();
  state.dirtyTr = true;
  $("replaybar").classList.remove("hidden");
  $("rp-slider").value = 1000;
  $("rp-time").textContent = fmt(baseT);
  fetchFrame();
}

async function close() {
  stopPlay();
  state.replaying = false;
  $("replaybar").classList.add("hidden");
  $("rp-time").textContent = "";
  // restaurar el presente: tracks vivos + trails reales
  try {
    const fc = await fetch("/api/tracks").then(r => r.json());
    const tracks = new Map();
    for (const f of fc.features || []) {
      enrich(f);
      tracks.set(f.properties.id, f);
    }
    state.tracks = tracks;
  } catch {}
  refreshTrails();
  state.dirtyT = state.dirtyTr = state.dirty3D = true;
  render2D();
}

function initReplay() {
  const btn = $("replay-btn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (!state.replaying) open();
  });
  $("rp-exit").addEventListener("click", close);
  $("rp-slider").addEventListener("input", () => {
    stopPlay();
    state.replayAt = sliderToTs();
    $("rp-time").textContent = fmt(state.replayAt);
    clearTimeout(debounce);
    debounce = setTimeout(fetchFrame, 180); // no martillear /api/replay por pixel
  });
  $("rp-play").addEventListener("click", () => {
    if (playing) { stopPlay(); return; }
    setPlayIcon(true);
    playing = setInterval(() => {
      state.replayAt = Math.min(state.replayAt + PLAY_STEP_MS, baseT);
      if (state.replayAt >= baseT) stopPlay();
      $("rp-slider").value = String(Math.round(
        ((state.replayAt - (baseT - SPAN_MS)) / SPAN_MS) * 1000));
      fetchFrame();
    }, 1000);
  });
  // logout durante replay → salir (la sesión premium terminó)
  window.addEventListener("ojo:auth", e => {
    if (!e.detail.authed && state.replaying) close();
  });
}

export { initReplay };
