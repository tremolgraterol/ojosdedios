// ui.js — panel de capas (estilo GEV), stats, toggle 3D.
import { state, visible, propFilter, KIND_COLOR } from "./state.js";
import { toast } from "./util.js";
import { syncMeteo } from "./meteo.js";
import { render2D } from "./map2d.js";
import { init3D } from "./view3d.js";

/* ---------- panel de capas ----------
   Patrón de gods-eye-view: rail lateral con grupos; cada fila lleva
   dot de color + nombre + contador vivo + chip de frescura del feed. */

const LAYER_GROUPS = [
  { label: "MOVIMIENTO", rows: [
    { k: "aircraft",  icon: "✈", name: "aéreo",      feeds: ["adsb", "opensky", "adsb_mil", "dump1090"] },
    { k: "vessel",    icon: "⚓", name: "marítimo",   feeds: ["ais"] },
    { k: "satellite", icon: "◉", name: "satélites",  feeds: ["celestrak"] },
    { k: "airport",   icon: "⬟", name: "aeropuertos", feeds: [] }, // dataset estático
  ]},
  { label: "VIGILANCIA", rows: [
    { k: "camera",    icon: "▣", name: "cámaras",    feeds: ["cam:windy", "cam:nycdot", "cam:ibi511", "cam:cctv"] },
  ]},
  { label: "EVENTOS", rows: [
    { k: "quake",     icon: "◉", name: "sismos",     feeds: ["usgs"] },
    { k: "volcano",   icon: "▲", name: "volcanes",   feeds: ["volcanoes"] },
    { k: "news",      icon: "◈", name: "noticias",   feeds: ["eonet"] },
    { k: "event",     icon: "⚠", name: "tráfico",    feeds: ["sfbay511"] },
  ]},
  { label: "CIBER DEFENSA", rows: [
    { k: "threat",    icon: "◆", name: "amenazas",   feeds: ["threatintel"] },
    { k: "attack",    icon: "⚔", name: "ataques",    feeds: ["hostwatch"] },
  ]},
];

const rowEls = new Map(); // kind -> {row, count, chip}

/* filtro premium: solo con sesión (ver auth). Militar|naval se OR-ean;
   país es AND extra. active se deriva: hay algún criterio marcado. */
const FILTER_ROWS = [
  { f: "military", icon: "✈", name: "solo militares", dot: "#ff4438" },
  { f: "naval",    icon: "⚓", name: "solo navales",   dot: "#8a97a5" },
];

function refreshFilterActive() {
  propFilter.active = !!(propFilter.military || propFilter.naval ||
    propFilter.country || propFilter.source);
}

function applyFilterChange() {
  refreshFilterActive();
  state.dirtyT = state.dirtyTr = state.dirty3D = true;
  render2D();
}

function buildPanel() {
  const el = document.getElementById("lpanel");
  if (!el) return;
  rowEls.clear();
  let html = `<div class="lp-head">CAPAS</div>`;
  for (const g of LAYER_GROUPS) {
    html += `<div class="lp-group">${g.label}</div>`;
    for (const r of g.rows) {
      const c = r.k === "camera" ? "#e04040" : (KIND_COLOR[r.k] || "#8fa");
      html += `<div class="lrow${visible[r.k] ? " on" : ""}" data-k="${r.k}">
        <span class="lr-dot" style="background:${c}"></span>
        <span class="lr-ico">${r.icon}</span>
        <span class="lr-name">${r.name}</span>
        <span class="lr-count" data-count>·</span>
        <span class="lr-chip" data-chip></span>
      </div>`;
    }
  }
  // grupo FILTROS — solo usuarios autenticados (premium)
  if (state.authed) {
    html += `<div class="lp-group${propFilter.active ? " fp-on" : ""}" id="fp-group">FILTROS ◈</div>`;
    for (const r of FILTER_ROWS) {
      html += `<div class="lrow frow${propFilter[r.f] ? " on" : ""}" data-f="${r.f}">
        <span class="lr-dot" style="background:${r.dot}"></span>
        <span class="lr-ico">${r.icon}</span>
        <span class="lr-name">${r.name}</span>
      </div>`;
    }
    html += `<div class="lrow frow fpreset" data-f="preset">
        <span class="lr-ico">⚔</span>
        <span class="lr-name">DEFENSA-NAVAL</span>
      </div>
      <div class="lrow fcty">
        <span class="lr-ico">◍</span>
        <input id="f-country" maxlength="2" placeholder="país ISO" value="${propFilter.country}"/>
      </div>`;
    // AMBIENTE — capa meteo premium (open-meteo, grilla del viewport)
    html += `<div class="lp-group">AMBIENTE ◈</div>
      <div class="lrow frow${visible.meteo ? " on" : ""}" data-meteo="1">
        <span class="lr-dot" style="background:#7fc9ff"></span>
        <span class="lr-ico">≋</span>
        <span class="lr-name">meteo · viento/mar</span>
      </div>`;
  }
  el.innerHTML = html;
  el.querySelectorAll(".lrow[data-k]").forEach(row => {
    const k = row.dataset.k;
    rowEls.set(k, {
      row,
      count: row.querySelector("[data-count]"),
      chip: row.querySelector("[data-chip]"),
    });
    row.addEventListener("click", () => {
      visible[k] = !visible[k];
      row.classList.toggle("on", visible[k]);
      state.dirtyT = state.dirtyC = state.dirtyTr = state.dirty3D = true;
      render2D();
    });
  });
  // wiring filtro premium
  el.querySelectorAll(".frow").forEach(row => {
    row.addEventListener("click", () => {
      const f = row.dataset.f;
      if (f === "preset") {
        // DEFENSA-NAVAL: activa militar+naval de una vez
        propFilter.military = propFilter.naval = true;
      } else {
        propFilter[f] = !propFilter[f];
        row.classList.toggle("on", propFilter[f]);
      }
      applyFilterChange();
      buildPanel(); // refresca .on del preset y el header fp-on
      updatePanelCounts(); updatePanelFeeds(state.feeds);
    });
  });
  const fcty = el.querySelector("#f-country");
  if (fcty) fcty.addEventListener("input", () => {
    propFilter.country = fcty.value.trim().toUpperCase();
    applyFilterChange();
  });
  // capa meteo: toggle → fetch perezoso de la grilla del viewport
  const mrow = el.querySelector("[data-meteo]");
  if (mrow) mrow.addEventListener("click", () => {
    visible.meteo = !visible.meteo;
    mrow.classList.toggle("on", visible.meteo);
    if (!visible.meteo) state.meteo.pts = []; // apagar = soltar los datos
    syncMeteo();
  });
}

// contadores por kind desde state (tracks); cámaras van aparte
function updatePanelCounts() {
  if (!rowEls.size) return;
  const n = {};
  for (const f of state.tracks.values()) n[f.properties.kind] = (n[f.properties.kind] || 0) + 1;
  n.camera = state.cameras.size;
  n.airport = state.airports ? state.airports.features.length : 0;
  for (const [k, r] of rowEls) {
    const c = n[k] || 0;
    r.count.textContent = c ? c.toLocaleString() : "0";
  }
}

// chip de frescura por fila: la fuente MÁS VIVA del grupo manda
function updatePanelFeeds(feeds) {
  if (!rowEls.size) return;
  for (const g of LAYER_GROUPS) for (const r of g.rows) {
    const el = rowEls.get(r.k);
    if (!el) continue;
    if (!r.feeds.length) { // dataset estático — sin frescura
      el.chip.className = "lr-chip"; el.chip.textContent = "static";
      continue;
    }
    let best = -1;
    for (const src of r.feeds) {
      const f = feeds[src];
      if (f && f.fresh_s >= 0 && (best < 0 || f.fresh_s < best)) best = f.fresh_s;
    }
    const cls = best < 0 ? "stale" : best < 90 ? "on" : best < 600 ? "warm" : "stale";
    el.chip.className = "lr-chip " + cls;
    el.chip.textContent = best < 0 ? "—" : best < 90 ? "ON" : best < 3600 ? `${Math.round(best / 60)}m` : `${Math.round(best / 3600)}h`;
  }
}

function updateStats() {
  const el = document.getElementById("stats");
  const n = { aircraft: 0, vessel: 0 };
  for (const f of state.tracks.values()) n[f.properties.kind] = (n[f.properties.kind] || 0) + 1;
  el.textContent =
    `${state.wsOk ? "●" : "○"} ${n.aircraft || 0} aéreo · ${n.vessel || 0} marítimo · ` +
    `${n.threat || 0} amenazas · ${n.attack || 0} ataques · ${state.cameras.size} cámaras`;
  updatePanelCounts();
}

// frescura real por fuente → chips del panel (heartbeat del pipeline)
async function updateFeeds() {
  try {
    const st = await fetch("/api/status").then(r => r.json());
    state.feeds = st.feeds || {};
    updatePanelFeeds(state.feeds);
  } catch { /* status caído — siguiente ciclo reintenta */ }
}

/* ---------- auth: sesión premium ----------
   El visor es público; filtros/histórico/METEO requieren login.
   /api/session decide: enabled=false (sin OJO_USERS) → botón oculto. */

function setAuthed(user) {
  state.authed = !!user;
  state.authUser = user || "";
  const btn = document.getElementById("auth-btn");
  if (!btn) return;
  btn.classList.toggle("authed", state.authed);
  btn.textContent = state.authed ? `◈ ${state.authUser}` : "◈";
  btn.title = state.authed ? `Salir (${state.authUser})` : "Acceso a funciones premium";
  // las features gated escuchan este evento para mostrarse/ocultarse
  window.dispatchEvent(new CustomEvent("ojo:auth", { detail: { authed: state.authed } }));
}

async function initAuth() {
  const btn = document.getElementById("auth-btn");
  if (!btn) return;
  let sess = { enabled: false, authed: false, user: "" };
  try { sess = await fetch("/api/session").then(r => r.json()); } catch {}
  state.authEnabled = !!sess.enabled;
  if (!state.authEnabled) return; // sin OJO_USERS → feature no existe
  btn.classList.remove("hidden");
  if (sess.authed) setAuthed(sess.user);

  const box = document.getElementById("authbox");
  const msg = document.getElementById("auth-msg");
  btn.addEventListener("click", async () => {
    if (state.authed) {
      await fetch("/api/logout", { method: "POST" }).catch(() => {});
      box.classList.add("hidden");
      setAuthed("");
      return;
    }
    box.classList.toggle("hidden");
  });
  document.getElementById("auth-go").addEventListener("click", async () => {
    msg.textContent = "";
    const user = document.getElementById("auth-user").value.trim();
    const pass = document.getElementById("auth-pass").value;
    try {
      const r = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user, pass }),
      });
      if (r.ok) {
        box.classList.add("hidden");
        document.getElementById("auth-pass").value = "";
        setAuthed(user);
      } else if (r.status === 429) {
        msg.textContent = "demasiados intentos — espera un minuto";
      } else {
        msg.textContent = "credenciales inválidas";
      }
    } catch { msg.textContent = "sin conexión"; }
  });
}

function initUI() {
  buildPanel();
  initAuth();
  // login/logout → reconstruir el panel (aparece/desaparece FILTROS ◈);
  // al salir se limpian los criterios para no dejar el mapa filtrado.
  window.addEventListener("ojo:auth", () => {
    if (!state.authed) {
      propFilter.military = propFilter.naval = false;
      propFilter.country = propFilter.source = "";
      applyFilterChange();
    }
    // features premium visibles solo con sesión
    const rp = document.getElementById("replay-btn");
    if (rp) rp.classList.toggle("hidden", !state.authed);
    buildPanel(); updatePanelCounts(); updatePanelFeeds(state.feeds);
  });
  const lp = document.getElementById("lpanel");
  const lb = document.getElementById("layers-btn");
  if (lb && lp) lb.addEventListener("click", () => lp.classList.toggle("closed"));

  document.getElementById("toggle3d").addEventListener("click", () => {
    if (typeof Cesium === "undefined") {
      toast("Cesium no cargó — revisa la conexión a cdn.jsdelivr.net");
      return;
    }
    state.is3d = !state.is3d;
    const c3 = document.getElementById("cesium3d");
    c3.classList.remove("warm"); // ya caliente → alterna hidden normal
    document.getElementById("map2d").classList.toggle("hidden", state.is3d);
    c3.classList.toggle("hidden", !state.is3d);
    document.getElementById("toggle3d").textContent = state.is3d ? "2D" : "3D";
    if (state.is3d && !state.viewer) init3D().catch(e => console.error("cesium init", e));
  });
}

export { updateStats, initUI, updateFeeds };
