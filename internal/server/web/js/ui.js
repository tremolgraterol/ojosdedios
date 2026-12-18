// ui.js — consola: panel de capas, búsqueda, stats, statusbar, vistas.
import { state, visible, propFilter, KIND_COLOR } from "./state.js";
import { toast, esc, flagImg, wireAlerts } from "./util.js";
import { syncMeteo, setParticles } from "./meteo.js";
import { syncRadar } from "./radar.js";
import { render2D } from "./map2d.js";
import { init3D } from "./view3d.js";
import { trackPopupHTML, selectInDock } from "./popup.js";
import { showAnalytics, hideAnalytics } from "./analytics.js";

/* ---------- panel de capas ----------
   Patrón de gods-eye-view: rail lateral con grupos; cada fila lleva
   dot de color + nombre + contador vivo + chip de frescura del feed.
   Iconos: librería Lucide (vendored) — nada de glifos ni SVG caseros. */

const LAYER_GROUPS = [
  { label: "MOVIMIENTO", rows: [
    { k: "aircraft",  icon: "plane",         name: "aéreo",       feeds: ["adsb", "opensky", "adsb_mil", "dump1090"] },
    { k: "vessel",    icon: "ship",          name: "marítimo",    feeds: ["ais"] },
    { k: "satellite", icon: "satellite",     name: "satélites",   feeds: ["celestrak"] },
    { k: "airport",   icon: "tower-control", name: "aeropuertos", feeds: [] }, // dataset estático
  ]},
  { label: "VIGILANCIA", rows: [
    { k: "camera",    icon: "cctv",          name: "cámaras",     feeds: ["cam:windy", "cam:nycdot", "cam:ibi511", "cam:cctv"] },
  ]},
  { label: "EVENTOS", rows: [
    { k: "quake",     icon: "activity",      name: "sismos",      feeds: ["usgs"] },
    { k: "volcano",   icon: "mountain",      name: "volcanes",    feeds: ["volcanoes"] },
    { k: "news",      icon: "newspaper",     name: "noticias",    feeds: ["eonet"] },
    { k: "event",     icon: "triangle-alert", name: "tráfico",    feeds: ["sfbay511"] },
  ]},
  { label: "CIBER DEFENSA", rows: [
    { k: "threat",    icon: "bug",           name: "amenazas",    feeds: ["threatintel"] },
    { k: "attack",    icon: "swords",        name: "ataques",     feeds: ["hostwatch"] },
  ]},
];

const rowEls = new Map(); // kind -> {row, count, chip}

/* filtro premium: solo con sesión (ver auth). Militar|naval se OR-ean;
   país es AND extra. active se deriva: hay algún criterio marcado. */
const FILTER_ROWS = [
  { f: "military", icon: "plane", name: "solo militares", dot: "#ff4438" },
  { f: "naval",    icon: "ship",  name: "solo navales",   dot: "#8a97a5" },
];

function refreshFilterActive() {
  propFilter.active = !!(propFilter.military || propFilter.naval ||
    propFilter.country || propFilter.source || propFilter.q);
}

function applyFilterChange() {
  refreshFilterActive();
  state.dirtyT = state.dirtyTr = state.dirty3D = true;
  render2D();
  renderFilterMatches();
}

/* ---------- búsqueda tipada → lista de resultados ----------
   El input filtra el mapa (passesFilter) Y lista coincidencias:
   nombre/callsign · ICAO24 · MMSI · tipo · país — click = volar+ficha. */

const KIND_BADGE = { aircraft: "plane", vessel: "ship", satellite: "satellite",
  quake: "activity", volcano: "mountain", news: "newspaper",
  event: "triangle-alert", threat: "bug", attack: "swords" };

function hitRow(p, icon) {
  const name = p.callsign || p.shipName || p.ip || p.headline || p.id;
  return `<div class="fhit" data-id="${esc(p.id)}" title="${esc(p.id)}">
    <i data-lucide="${icon || KIND_BADGE[p.kind] || "locate-fixed"}"></i>
    <span class="fh-name">${esc(name)}</span>
    ${p.countryName ? `<span class="fh-cty">${flagImg(p)}${esc(p.iso)}</span>` : ""}
  </div>`;
}

function wireHits(box) {
  window.lucide?.createIcons?.();
  box.querySelectorAll(".fhit[data-id]").forEach(el =>
    el.addEventListener("click", () => {
      const f = state.tracks.get(el.dataset.id);
      if (!f) return;
      const p = f.properties;
      if (state.view === "analytics") setView("map"); // volver al mapa para verlo
      if (!state.is3d && state.map) {
        state.map.flyTo({ center: [p._lon, p._lat], zoom: Math.max(state.map.getZoom(), 6), duration: 1200 });
      }
      state.selectedTrack = p.id;
      selectInDock(trackPopupHTML(p), p);
    }));
}

function renderSearchHits(box) {
  const q = propFilter.q;
  if (q.length < 2) { box.innerHTML = ""; return; }
  let html = "", n = 0;
  for (const f of state.tracks.values()) {
    const p = f.properties;
    if (!(p._search || "").includes(q)) continue;
    html += hitRow(p);
    if (++n >= 8) break;
  }
  box.innerHTML = n ? html
    : `<div class="fhit fh-none">sin coincidencias</div>`;
  wireHits(box);
}

// coincidencias del filtro premium activo: los objetos matcheados quedan
// visibles Y listados — un filtro que solo limpia el mapa parece roto
// cuando sus objetivos viven en otro océano.
function renderFilterMatches() {
  const box = document.getElementById("f-matches");
  if (!box) return;
  if (!propFilter.active) { box.innerHTML = ""; return; }
  const { military, naval, country, source, q } = propFilter;
  let html = "", n = 0, total = 0;
  for (const f of state.tracks.values()) {
    const p = f.properties;
    if (!visible[p.kind]) continue;
    if ((military || naval) && !(military && p.military || naval && p.naval)) continue;
    if (country && p.iso !== country) continue;
    if (source && (p.meta?.source || "") !== source) continue;
    if (q && !(p._search || "").includes(q)) continue;
    total++;
    if (n < 8) { html += hitRow(p); n++; }
  }
  box.innerHTML = (total ? html : "") +
    `<div class="fh-none">${total} coincidencias${total > 8 ? " (mostrando 8)" : ""}</div>`;
  wireHits(box);
}

function buildPanel() {
  const el = document.getElementById("lpanel");
  if (!el) return;
  rowEls.clear();
  let html = "";
  for (const g of LAYER_GROUPS) {
    html += `<div class="lp-group">${g.label}</div>`;
    for (const r of g.rows) {
      const c = r.k === "camera" ? "#e04040" : (KIND_COLOR[r.k] || "#8fa");
      html += `<div class="lrow${visible[r.k] ? " on" : ""}" data-k="${r.k}">
        <span class="lr-dot" style="background:${c}"></span>
        <i class="lr-ico" data-lucide="${r.icon}"></i>
        <span class="lr-name">${r.name}</span>
        <span class="lr-count" data-count>·</span>
        <span class="lr-chip" data-chip></span>
      </div>`;
    }
  }
  // grupos premium — solo usuarios autenticados
  if (state.authed) {
    html += `<div class="lp-group${propFilter.active ? " fp-on" : ""}" id="fp-group">FILTROS <i data-lucide="lock"></i></div>
      <div class="lrow fsearch${propFilter.q ? " on" : ""}">
        <i class="lr-ico" data-lucide="search"></i>
        <input id="f-q" placeholder="nombre · icao · mmsi · tipo · país" value="${esc(propFilter.q)}"/>
        <i class="lr-ico fclear" id="f-clear" data-lucide="x" title="limpiar búsqueda"></i>
      </div>
      <div id="f-hits"></div>`;
    for (const r of FILTER_ROWS) {
      html += `<div class="lrow frow${propFilter[r.f] ? " on" : ""}" data-f="${r.f}">
        <span class="lr-dot" style="background:${r.dot}"></span>
        <i class="lr-ico" data-lucide="${r.icon}"></i>
        <span class="lr-name">${r.name}</span>
        <span class="lr-count" data-fcount="${r.f}"></span>
      </div>`;
    }
    html += `<div class="lrow frow fpreset${propFilter.military && propFilter.naval ? " on" : ""}" data-f="preset">
        <i class="lr-ico" data-lucide="swords"></i>
        <span class="lr-name">DEFENSA-NAVAL</span>
        <span class="lr-count" data-fcount="preset"></span>
      </div>
      <div class="lrow fcty${propFilter.country ? " on" : ""}">
        <i class="lr-ico" data-lucide="flag"></i>
        <input id="f-country" maxlength="2" placeholder="país ISO" value="${propFilter.country}"/>
      </div>
      <div id="f-matches"></div>`;
    // AMBIENTE — capas premium: meteo (campo), radar animado, partículas
    html += `<div class="lp-group">AMBIENTE <i data-lucide="lock"></i></div>
      <div class="lrow frow${visible.meteo ? " on" : ""}" data-meteo="1">
        <span class="lr-dot" style="background:#7fc9ff"></span>
        <i class="lr-ico" data-lucide="wind"></i>
        <span class="lr-name">meteo · viento/mar</span>
      </div>
      <div class="lrow frow${visible.radar ? " on" : ""}" data-radar="1">
        <span class="lr-dot" style="background:#8a97ff"></span>
        <i class="lr-ico" data-lucide="radar"></i>
        <span class="lr-name">radar · lluvia</span>
      </div>
      <div id="radar-tl" class="rtime" style="display:${visible.radar ? "" : "none"}">
        <button id="rt-play" class="rt-btn" title="play/pausa"><i data-lucide="pause"></i></button>
        <input id="rt-range" class="rt-range" type="range" min="0" value="0"/>
        <span id="rt-label"></span>
      </div>
      <div class="lrow frow${visible.parts ? " on" : ""}" data-parts="1">
        <span class="lr-dot" style="background:#9ff5ff"></span>
        <i class="lr-ico" data-lucide="tornado"></i>
        <span class="lr-name">viento ~ partículas</span>
      </div>`;
  }
  el.innerHTML = html;
  window.lucide?.createIcons?.();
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
    fcty.closest(".fcty").classList.toggle("on", !!propFilter.country);
    applyFilterChange();
  });
  // búsqueda tipada: ES un filtro — filtra el mapa + lista resultados clickeables.
  // La fila se ilumina (.on) mientras haya texto; × lo limpia.
  const fq = el.querySelector("#f-q");
  const fhits = el.querySelector("#f-hits");
  if (fq) {
    const srow = fq.closest(".fsearch");
    fq.addEventListener("input", () => {
      propFilter.q = fq.value.trim().toLowerCase();
      srow.classList.toggle("on", !!propFilter.q);
      applyFilterChange();
      renderSearchHits(fhits);
    });
    // createIcons() re-reemplaza el <svg> del × en cada render → el click se
    // delega en la fila (nodo estable) en vez de colgar del icono efímero
    srow.addEventListener("click", (e) => {
      if (!e.target.closest("#f-clear")) return;
      fq.value = ""; propFilter.q = "";
      srow.classList.remove("on");
      applyFilterChange();
      renderSearchHits(fhits);
    });
  }
  // capa meteo: toggle → fetch perezoso de la grilla del viewport
  const mrow = el.querySelector("[data-meteo]");
  if (mrow) mrow.addEventListener("click", () => {
    visible.meteo = !visible.meteo;
    mrow.classList.toggle("on", visible.meteo);
    if (!visible.meteo) state.meteo.pts = []; // apagar = soltar los datos
    syncMeteo();
  });
  // radar animado: frames RainViewer + timeline en el dock
  const rrow = el.querySelector("[data-radar]");
  if (rrow) rrow.addEventListener("click", () => {
    visible.radar = !visible.radar;
    rrow.classList.toggle("on", visible.radar);
    syncRadar();
  });
  // partículas de viento: advectadas por el campo u/v (necesita grilla)
  const prow = el.querySelector("[data-parts]");
  if (prow) prow.addEventListener("click", () => {
    setParticles(!visible.parts);
    prow.classList.toggle("on", visible.parts);
    syncMeteo(); // si meteo está apagada, igual hace falta el campo
  });
}

// contadores por kind desde state (tracks); cámaras van aparte.
// También: conteo por criterio de filtro (cuántos matchea cada fila)
// y la lista de coincidencias — se refrescan con los stats.
function updatePanelCounts() {
  if (!rowEls.size) return;
  const n = { military: 0, naval: 0 };
  for (const f of state.tracks.values()) {
    const p = f.properties;
    n[p.kind] = (n[p.kind] || 0) + 1;
    if (p.military) n.military++;
    if (p.naval) n.naval++;
  }
  n.camera = state.cameras.size;
  n.airport = state.airports ? state.airports.features.length : 0;
  for (const [k, r] of rowEls) {
    const c = n[k] || 0;
    r.count.textContent = c ? c.toLocaleString() : "0";
  }
  const el = document.getElementById("lpanel");
  if (el) {
    const set = (f, v) => {
      const s = el.querySelector(`[data-fcount="${f}"]`);
      if (s) s.textContent = v ? v.toLocaleString() : "";
    };
    set("military", n.military); set("naval", n.naval);
    set("preset", n.military + n.naval);
  }
  renderFilterMatches();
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

/* ---------- statusbar: pulso del sistema siempre visible ----------
   ws ●·○ + feeds ON/stale + coords cursor + reloj UTC. */

function updateStatusBar() {
  const ws = document.getElementById("sb-ws");
  if (ws) {
    ws.textContent = state.wsOk ? "● WS" : "○ WS";
    ws.className = state.wsOk ? "on" : "off";
  }
}

function updateFeedsBar(feeds) {
  const el = document.getElementById("sb-feeds");
  if (!el) return;
  let html = "";
  for (const [src, f] of Object.entries(feeds)) {
    const fs = f.fresh_s ?? -1;
    const cls = fs < 0 ? "stale" : fs < 90 ? "on" : fs < 600 ? "warm" : "stale";
    html += `<span class="sb-feed ${cls}" title="${esc(src)} · hace ${fs < 0 ? "—" : fs + "s"}">${esc(src)} ${f.count ?? 0}</span>`;
  }
  el.innerHTML = html;
}

function updateStats() {
  const el = document.getElementById("stats");
  const n = { aircraft: 0, vessel: 0 };
  for (const f of state.tracks.values()) n[f.properties.kind] = (n[f.properties.kind] || 0) + 1;
  el.textContent =
    `${state.wsOk ? "●" : "○"} ${n.aircraft || 0} aéreo · ${n.vessel || 0} marítimo · ` +
    `${n.threat || 0} amenazas · ${n.attack || 0} ataques · ${state.cameras.size} cámaras`;
  updateStatusBar();
  updatePanelCounts();
}

// frescura real por fuente → chips del panel + statusbar (heartbeat del pipeline)
async function updateFeeds() {
  try {
    const st = await fetch("/api/status").then(r => r.json());
    state.feeds = st.feeds || {};
    updatePanelFeeds(state.feeds);
    updateFeedsBar(state.feeds);
  } catch { /* status caído — siguiente ciclo reintenta */ }
}

/* ---------- vistas del stage: mapa 2D/3D ↔ analítica ----------
   #stage es un dock: solo un hijo visible a la vez. El replay vive
   dentro del stage y solo tiene sentido sobre el mapa. */

function setView(v) { // "map" | "analytics"
  if (state.view === v) return;
  state.view = v;
  const an = v === "analytics";
  document.getElementById("analytics").classList.toggle("hidden", !an);
  document.getElementById("analytics-btn")?.classList.toggle("on", an);
  document.getElementById("map2d").classList.toggle("hidden", an || state.is3d);
  const c3 = document.getElementById("cesium3d");
  c3.classList.toggle("hidden", an || !state.is3d);
  // el replay vive sobre el mapa — en analítica se esconde (y vuelve al regresar)
  document.getElementById("replaybar").classList.toggle("hidden", an || !state.replaying);
  if (an) showAnalytics(); else hideAnalytics();
}

/* ---------- auth: sesión premium ----------
   El visor es público; filtros/histórico/METEO/analítica requieren login.
   /api/session decide: enabled=false (sin OJO_USERS) → botón oculto. */

function setAuthed(user) {
  state.authed = !!user;
  state.authUser = user || "";
  const btn = document.getElementById("auth-btn");
  if (!btn) return;
  btn.classList.toggle("authed", state.authed);
  btn.innerHTML = `<i data-lucide="key-round"></i>` +
    (state.authed ? `<span class="auth-u">${esc(state.authUser)}</span>` : "");
  window.lucide?.createIcons?.();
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
  wireAlerts(); // badge atenuado desde el arranque (antes del primer toast)
  // login/logout → reconstruir el panel (aparece/desaparece FILTROS);
  // al salir se limpian los criterios para no dejar el mapa filtrado.
  window.addEventListener("ojo:auth", () => {
    if (!state.authed) {
      propFilter.military = propFilter.naval = false;
      propFilter.country = propFilter.source = propFilter.q = "";
      applyFilterChange();
      if (state.view === "analytics") setView("map"); // vista premium terminó
    }
    // features premium visibles solo con sesión
    for (const id of ["replay-btn", "analytics-btn"]) {
      const b = document.getElementById(id);
      if (b) b.classList.toggle("hidden", !state.authed);
    }
    buildPanel(); updatePanelCounts(); updatePanelFeeds(state.feeds);
  });
  // secciones plegables: .rtab con data-sec pliega su sección
  // (#al-head es .rtab pero sin data-sec — su toggle vive en util.js)
  document.querySelectorAll(".rtab[data-sec]").forEach(t =>
    t.addEventListener("click", () =>
      document.getElementById(t.dataset.sec).classList.toggle("closed")));
  const lb = document.getElementById("layers-btn");
  if (lb) lb.addEventListener("click", () =>
    document.getElementById("sec-cap").classList.toggle("closed"));

  const an = document.getElementById("analytics-btn");
  if (an) an.addEventListener("click", () =>
    setView(state.view === "analytics" ? "map" : "analytics"));

  document.getElementById("toggle3d").addEventListener("click", () => {
    if (typeof Cesium === "undefined") {
      toast("Cesium no cargó — revisa la conexión a cdn.jsdelivr.net");
      return;
    }
    if (state.view === "analytics") setView("map"); // el 3D es sobre el mapa
    state.is3d = !state.is3d;
    const c3 = document.getElementById("cesium3d");
    c3.classList.remove("warm"); // ya caliente → alterna hidden normal
    document.getElementById("map2d").classList.toggle("hidden", state.is3d);
    c3.classList.toggle("hidden", !state.is3d);
    document.getElementById("toggle3d").textContent = state.is3d ? "2D" : "3D";
    if (state.is3d && !state.viewer) init3D().catch(e => console.error("cesium init", e));
  });
  // reloj UTC del statusbar
  const clk = document.getElementById("sb-clock");
  if (clk) setInterval(() => {
    clk.textContent = new Date().toISOString().slice(11, 19) + "Z";
  }, 1000);
  window.lucide?.createIcons?.();
}

export { updateStats, initUI, updateFeeds, setView };
