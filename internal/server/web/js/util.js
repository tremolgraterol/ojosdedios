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

function toast(msg, kind, onClick) {
  const box = document.getElementById("toasts");
  // máximo 4 toasts: descarta los más viejos para no tapar el header
  while (box.children.length >= 4) box.firstChild.remove();
  const t = document.createElement("div");
  t.className = "toast";
  if (kind === "vessel") t.style.borderLeftColor = "#38a5ff";
  else if (kind === "aircraft") t.style.borderLeftColor = "#ffb020";
  if (onClick) {
    t.style.pointerEvents = "auto";
    t.style.cursor = "pointer";
    t.addEventListener("click", () => { onClick(); t.remove(); });
  }
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), 8500);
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

export { toast, esc, flagImg, hexA, havKm, SQUAWK_ALERTS };
