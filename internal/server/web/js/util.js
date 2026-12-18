// util.js — helpers puros compartidos.

const SQUAWK_ALERTS = {
  "7500": "SECUESTRO AÉREO",
  "7600": "FALLA DE RADIO",
  "7700": "EMERGENCIA",
  "7777": "INTERCEPTACIÓN",
};

// <img> HTML de bandera para popups/infobox.

function flagImg(p) {
  return p.iso ? `<img src="/flags/4x3/${p.iso.toLowerCase()}.svg" alt="${p.iso}" style="height:11px;width:auto;vertical-align:middle;margin-right:4px;border-radius:1px">` : "";
}

/* ---------- utilidades ---------- */

/* ---------- ALERTAS: contenedor docked (antes toasts flotantes) ----------
   Las alertas son un log con scroll, no ventanas emergentes: el mapa
   nunca queda tapado. Badge = no leídas mientras está plegado.
   kind "bad" (emergencias) despliega el panel solo — no se pierden. */

const MAX_ALERTS = 50;
let _unread = 0, _wired = false;

function wireAlerts() {
  if (_wired) return;
  _wired = true;
  const box = document.getElementById("alerts");
  const badge = document.getElementById("al-badge");
  if (!box || !badge) return;
  badge.classList.add("zero");
  // la cabecera completa pliega; ✕ limpia sin plegar
  document.getElementById("al-head").addEventListener("click", e => {
    if (e.target.closest("#al-clear")) return;
    box.classList.toggle("closed");
    if (!box.classList.contains("closed")) { // al abrir, todo leído
      _unread = 0; badge.textContent = "0"; badge.classList.add("zero");
    }
  });
  document.getElementById("al-clear").addEventListener("click", () => {
    document.getElementById("al-list").innerHTML = "";
    _unread = 0; badge.textContent = "0"; badge.classList.add("zero");
  });
}

function toast(msg, kind, onClick) {
  wireAlerts();
  const box = document.getElementById("alerts");
  const list = document.getElementById("al-list");
  const badge = document.getElementById("al-badge");
  if (!list) return;
  while (list.children.length >= MAX_ALERTS) list.lastChild.remove(); // FIFO
  const t = document.createElement("div");
  t.className = "al-row" + (kind === "bad" ? " bad" : kind === "vessel" ? " vessel"
    : kind === "aircraft" ? " aircraft" : "");
  const hh = new Date().toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" });
  const ts = document.createElement("span");
  ts.className = "al-t"; ts.textContent = hh;
  const m = document.createElement("span");
  m.className = "al-m"; m.textContent = msg;
  t.append(ts, m);
  if (onClick) {
    t.classList.add("clk");
    t.addEventListener("click", onClick); // la fila queda en el log tras el clic
  }
  list.prepend(t);
  // emergencia → desplegar siempre; el resto solo suma al badge plegado
  if (kind === "bad") {
    box.classList.remove("closed");
    _unread = 0; badge.textContent = "0"; badge.classList.add("zero");
  } else if (box.classList.contains("closed")) {
    _unread++;
    badge.textContent = String(_unread);
    badge.classList.remove("zero");
  }
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16 & 255, n >> 8 & 255, n & 255, a];
}

function havKm(lon1, lat1, lon2, lat2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Los rastros NO se acumulan en el navegador: se sirven desde la tabla
// track_history (PostGIS) vía /api/trails — la memoria queda acotada y
// no hay fuga de rastros huérfanos. La punta predicha se añade al render.

export { toast, esc, flagImg, hexA, havKm, SQUAWK_ALERTS, wireAlerts };
