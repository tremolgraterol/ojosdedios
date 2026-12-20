// net.js — WebSocket + fetch de trails.
import { state, enrich } from "./state.js";
import { dropTrack } from "./motion.js";
import { toast } from "./util.js";
import { updateStats } from "./ui.js";
import { loadHistory } from "./map2d.js";
import { showInfoPanel } from "./view3d.js";

const alerted = new Set(); // id:squawk ya alertado — no repetir toasts

/* ---------- websocket ---------- */

let _ws = null;

function connect() {
  if (_ws && (_ws.readyState === WebSocket.OPEN || _ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = _ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    if (state.wsOk === false) console.log("[ws] reconectado");
    state.wsOk = true; updateStats();
  };
  ws.onclose = () => { state.wsOk = false; updateStats(); setTimeout(connect, 3000); };
  ws.onerror = () => ws.close();
  ws.onmessage = m => {
    let ev;
    try { ev = JSON.parse(m.data); } catch { return; }
    handleEvent(ev);
  };
}
// BFCache: al volver a la pestaña el WS queda zombie (ni open ni close fiables)
// → forzar recierre + reconexión para recibir snapshot fresco.
window.addEventListener("pageshow", e => {
  if (e.persisted) {
    try { _ws && _ws.close(); } catch {}
    _ws = null;
    connect();
  }
});

function handleEvent(ev) {
  // en modo replay el mapa muestra el pasado — el live no debe pisarlo
  if (state.replaying &&
      (ev.type === "snapshot" || ev.type === "track" || ev.type === "track-remove")) return;
  switch (ev.type) {
    case "snapshot": {
      const feats = ev.data?.tracks?.features || [];
      for (const f of feats) {
        enrich(f);
        state.tracks.set(f.properties.id, f);
      }
      console.log(`[ws] snapshot recibido: ${feats.length} features → state.tracks=${state.tracks.size}`);
      state.dirtyT = state.dirty3D = state.dirtyTr = true;
      break;
    }
    case "track":
      enrich(ev.data);
      state.tracks.set(ev.data.properties.id, ev.data);
      state.dirtyT = state.dirty3D = true;
      if (ev.data.properties.kind !== "event") state.dirtyTr = true;
      if (ev.data.properties.emerg) {
        const p = ev.data.properties;
        const key = p.id + ":" + p.squawk;
        if (!alerted.has(key)) {
          alerted.add(key);
          toast(`🚨 ${p.emerg} — ${p.callsign || p.id}`, "bad", () => {
            if (state.is3d) {
              showInfoPanel(ev.data);
            } else {
              state.map.flyTo({ center: [p.lon, p.lat], zoom: 7, essential: true });
            }
          });
        }
      }
      break;
    case "track-remove":
      state.tracks.delete(ev.data.id); dropTrack(ev.data.id);
      state.dirtyT = state.dirty3D = true;
      break;
    case "cameras":
    case "camera": {
      const feats = ev.data?.features || [ev.data];
      for (const f of feats) state.cameras.set(f.properties.id, f);
      state.dirtyC = true;
      break;
    }
    case "geofence": {
      const g = ev.data;
      // 731+ eventos/min con barcos↔cámaras Windy = ruido. Toast solo si:
      // aeronave siempre · barco solo si militar o muy cerca (<800m) · y solo enter.
      const p = g.track;
      const military = p.meta?.military || p.meta?.shipType === 35 || p.meta?.shipType === 55;
      const interesting = g.action === "enter" &&
        (p.kind === "aircraft" || military || g.dist_m < 800);
      if (!interesting) break;
      const icon = p.kind === "aircraft" ? "✈" : "⚓";
      const name = p.callsign || p.id.split(":")[1] || p.id;
      const cam = g.camera.name || g.camera.id;
      // clic en el toast → volar a la posición del track y pulsar su rastro
      const fly = () => {
        const lon = g.track.lon ?? state.tracks.get(g.track.id)?.geometry.coordinates[0];
        const lat = g.track.lat ?? state.tracks.get(g.track.id)?.geometry.coordinates[1];
        if (lon == null || lat == null) return;
        if (state.is3d && state.viewer) {
          state.viewer.camera.flyTo({
            destination: Cesium.Cartesian3.fromDegrees(lon, lat, 80000),
            duration: 1.5,
          });
        } else if (state.map) {
          state.map.flyTo({ center: [lon, lat], zoom: Math.max(state.map.getZoom(), 10), duration: 1500 });
        }
        loadHistory(g.track.id);
      };
      toast(`${g.action === "enter" ? "▸" : "◂"} ${icon} ${name}  →  📷 ${cam}  ·  ${Math.round(g.dist_m)} m`,
        g.track.kind, fly);
      break;
    }
  }
}

/* ---------- arranque ---------- */

// Rastros desde la tabla track_history — reemplazo total cada 45s.
// La ventana (30min/60pts) acota la memoria: lo viejo lo libera el GC.

async function refreshTrails() {
  try {
    // barcos solo cuando el zoom los hace visibles (27k × 60pts = ~15MB)
    const kinds = !state.map || state.map.getZoom() >= 3
      ? "aircraft,vessel,satellite" : "aircraft,satellite";
    const fc = await fetch(`/api/trails?max_age_m=30&per_track=60&kinds=${kinds}`)
      .then(r => r.json());
    const fresh = new Map();
    for (const f of fc.features || []) {
      const g = f.geometry || {};
      // MultiLineString (rastros con cortes por saltos) o LineString plano.
      fresh.set(f.properties.id, g.type === "MultiLineString" ? g.coordinates : [g.coordinates]);
    }
    state.trails = fresh;
    state._trailsVer = (state._trailsVer || 0) + 1; // versión: rebuild 3D solo si cambia
    state.dirtyTr = state.dirty3D = true;
  } catch { /* sin histórico aún — conserva lo que haya */ }
}

export { connect, refreshTrails };
