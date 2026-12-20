// popup.js — HTML de popups (MapLibre) e infobox.
import { esc, flagImg } from "./util.js";
import { state, navStatusName } from "./state.js";
import { displayPos } from "./motion.js";

function trackPopupHTML(p) {
  if (p.kind === "event") {
    return `<div class="popup-title"><i data-lucide="triangle-alert"></i> ${esc(p.callsign || "evento")}</div>` +
      `<div class="popup-meta">${esc(p.headline || "")}\n` +
      `${esc(p.source)} · ${esc(p.severity || "?")}${p.area ? " · " + esc(p.area) : ""}</div>`;
  }
  if (p.kind === "quake") {
    return `<div class="popup-title"><i data-lucide="activity"></i> ${esc(p.callsign || "sismo")}</div>` +
      `<div class="popup-meta">magnitud: M${(p.mag || 0).toFixed(1)}` +
      ` · profundidad: ${(p.depthKm || 0).toFixed(1)} km\n` +
      `${esc(p.place || "")}${p.url ? `\n${esc(p.url)}` : ""}</div>`;
  }
  if (p.kind === "volcano") {
    return `<div class="popup-title"><i data-lucide="mountain"></i> ${esc(p.callsign || "volcán")}</div>` +
      `<div class="popup-meta">nivel: ${esc(p.alertLevel || "?")}` +
      `${p.synopsis ? "\n" + esc(p.synopsis) : ""}</div>`;
  }
  if (p.kind === "news") {
    return `<div class="popup-title"><i data-lucide="newspaper"></i> ${esc(p.headline || p.callsign || "noticia")}</div>` +
      `<div class="popup-meta">${esc(p.domain || "")} · ${esc(p.place || "")}\n` +
      `${p.url ? esc(p.url) : ""}</div>`;
  }
  if (p.kind === "threat") {
    const tipo = p.tiKind === "c2" ? "BOTNET C2" : p.tiKind === "malware_host" ? "HOST MALICIOSO" : "SCANNER/BRUTEFORCE";
    const lines = [
      `ip: ${esc(p.ip)}`,
      `tipo: ${tipo}`,
      `feed: ${esc(p.tiFeed)}`,
      p.malware ? `malware: ${esc(p.malware)}` : null,
      p.port ? `puerto: ${p.port}` : null,
      p.isp ? `isp: ${esc(p.isp)}` : null,
      (p.city || p.countryName) ? `${esc(p.city)}${p.city && p.countryName ? ", " : ""}${esc(p.countryName)}` : null,
      `act: ${esc(p.updated_at)}`,
    ].filter(Boolean);
    return `<div class="popup-title"><i data-lucide="bug"></i> ${esc(p.ip || p.id)}</div><div class="popup-meta">${lines.join("\n")}</div>`;
  }
  if (p.kind === "attack") {
    const lines = [
      `ip origen: ${esc(p.ip)}`,
      p.via ? `vía: ${esc(p.via)}` : null,
      `hits: ${p.hits}`,
      p.isp ? `isp: ${esc(p.isp)}` : null,
      (p.city || p.countryName) ? `${esc(p.city)}${p.city && p.countryName ? ", " : ""}${esc(p.countryName)}` : null,
      `act: ${esc(p.updated_at)}`,
    ].filter(Boolean);
    return `<div class="popup-title"><i data-lucide="swords"></i> ${esc(p.ip || p.id)} → nosotros</div><div class="popup-meta">${lines.join("\n")}</div>`;
  }
  // ficha movimiento (aéreo/marítimo/satelital) — foto cuando hay fuente
  if (p.kind === "aircraft") {
    const icao = (p.id.split(":")[1] || "").toLowerCase();
    const photo = icao ? photoHTML(`/api/photo?icao=${esc(icao)}${p.reg ? "&reg=" + encodeURIComponent(p.reg) : ""}${p.icaoType ? "&type=" + encodeURIComponent(p.icaoType) : ""}`) : "";
    const rows = [
      kv("id", p.id), kv("reg", p.reg), kv("tipo", p.icaoType),
      kv("alt", Math.round(p.alt_m || 0) + " m", "alt"), kv("vel", (p.speed_ms || 0).toFixed(1) + " m/s", "vel"),
      kv("rumbo", Math.round(p.heading_deg || 0) + "°", "rumbo"), kv("squawk", p.squawk),
      kv("estado", p.on_ground ? "en tierra" : "en vuelo", "estado"),
      kv("src", p.source), kv("act", (p.updated_at || "").slice(11, 19) + "Z", "act"),
    ].join("");
    return `<div class="popup-title">${p.emerg ? '<i data-lucide="siren"></i> ' : ""}<i data-lucide="plane"></i> ${esc(p.callsign || p.id)}</div>` +
      photo +
      `<div class="pp-grid">${rows}</div>` +
      `<div class="popup-meta">${[
        p.emerg ? `🚨 ${esc(p.emerg)}` : null,
        p.countryName ? `${flagImg(p)} ${esc(p.countryName)}` : null,
        p.military ? "⚠ MILITAR" : null,
      ].filter(Boolean).join("\n")}</div>`;
  }
  if (p.kind === "vessel") {
    const name = p.shipName || p.callsign || "";
    const mmsi = p.id.split(":")[1] || "";
    const cog = Math.round(p.heading_deg || 0);
    // proa ≠ COG cuando deriva/crabbing — se muestra solo si difieren
    const proa = p.hdgTrue >= 0 && Math.round(p.hdgTrue) !== cog ? Math.round(p.hdgTrue) + "°" : null;
    const rows = [
      kv("estado", navStatusName(p.navStatus), "nav"),
      kv("mmsi", mmsi), kv("imo", p.imo), kv("indicativo", p.shipCall),
      kv("tipo", vesselTypeName(p.shipType)),
      kv("eslora×manga", p.shipDims && p.shipDims + " m"),
      kv("calado", p.draught ? p.draught.toFixed(1) + " m" : null),
      kv("destino", p.shipDest), kv("eta", p.eta),
      kv("vel", ((p.speed_ms || 0) / 0.514444).toFixed(1) + " kn", "velkn"),
      kv("cog", cog + "°", "rumbo"), kv("proa", proa, "proa"),
      kv("rot", p.rot != null ? p.rot.toFixed(1) + "°/min" : null, "rot"),
      kv("src", p.source), kv("act", (p.updated_at || "").slice(11, 19) + "Z", "act"),
    ].join("");
    const links = [
      mmsi ? `<a href="https://www.marinetraffic.com/en/ais/details/ships/mmsi:${esc(mmsi)}" target="_blank" rel="noopener">marinetraffic ↗</a>` : "",
      p.imo ? `<a href="https://www.vesselfinder.com/vessels/details/${esc(String(p.imo))}" target="_blank" rel="noopener">vesselfinder ↗</a>` : "",
      p.imo ? `<a href="https://www.balticshipping.com/vessel/imo/${esc(String(p.imo))}" target="_blank" rel="noopener">balticshipping ↗</a>` : "",
    ].filter(Boolean).join(" ");
    // foto verificada por identificador: Wikidata (P587 MMSI / P458 IMO);
    // el CDN de marinetraffic (showphoto.aspx) murió — 522 permanente.
    // No hay API gratuita con cobertura real → silueta honesta por tipo.
    const vphoto = photoHTML(
      `/api/photo?mmsi=${esc(mmsi)}${p.imo ? "&imo=" + encodeURIComponent(p.imo) : ""}`,
      true, vesselSVGInner(p.shipType));
    return `<div class="popup-title"><i data-lucide="anchor"></i> ${esc(name || p.id)}</div>` +
      vphoto +
      `<div class="pp-grid">${rows}</div>` +
      `<div class="popup-meta">${[
        p.naval ? "⚠ NAVAL/MILITAR" : null,
        p.countryName ? `${flagImg(p)} ${esc(p.countryName)}` : null, links,
      ].filter(Boolean).join("\n")}</div>`;
  }
  const lines = [
    `id: ${esc(p.id)}`,
    p.callsign ? `callsign: ${esc(p.callsign)}` : null,
    p.kind === "satellite"
      ? `alt: ${Math.round(p.altKm || (p.alt_m || 0) / 1000)} km  vel: ${(p.velKms || (p.speed_ms || 0) / 1000).toFixed(2)} km/s`
      : `alt: ${Math.round(p.alt_m || 0)} m  vel: ${(p.speed_ms || 0).toFixed(1)} m/s`,
    `rumbo: ${Math.round(p.heading_deg || 0)}°  src: ${esc(p.source)}`,
    p.emerg ? `🚨 ${esc(p.emerg)} (squawk ${esc(p.squawk)})` : null,
    p.countryName ? `${flagImg(p)} ${esc(p.countryName)}` : null,
    p.reg ? `reg: ${esc(p.reg)}` : null,
    p.icaoType ? `tipo: ${esc(p.icaoType)}` : null,
    p.military ? `⚠ MILITAR` : null,
    p.shipName ? `barco: ${esc(p.shipName)}` : null,
    p.shipDest ? `destino: ${esc(p.shipDest)}` : null,
    `act: ${esc(p.updated_at)}`,
  ].filter(Boolean);
  return `<div class="popup-title">${esc(p.callsign || p.id)}</div><div class="popup-meta">${lines.join("\n")}</div>`;
}

function kv(k, v, live, src) {
  return v ? `<div class="pp-kv"${src ? ` data-src="${src}"` : ""}><span>${esc(k)}</span><b${live ? ` data-lv="${live}"` : ""}>${esc(v)}</b></div>` : "";
}

// Quita filas de enriquecimiento previas del mismo origen (reemplazar, no acumular)
function clearSrcRows(el, src) {
  el.querySelectorAll(`[data-src="${src}"]`).forEach(n => n.remove());
}

/* ---------- ficha viva: sigue al objeto y actualiza valores ---------- */

// Resuelve el valor actual de un campo data-lv según el track.
function liveVal(key, p) {
  const sat = p.kind === "satellite";
  switch (key) {
    case "alt":   return sat ? Math.round((p.alt_m || 0) / 1000).toLocaleString() + " km"
                             : Math.round(p.alt_m || 0).toLocaleString() + " m";
    case "vel":   return sat ? ((p.speed_ms || 0) / 1000).toFixed(2) + " km/s"
                             : (p.speed_ms || 0).toFixed(1) + " m/s";
    case "rumbo": return Math.round(p.heading_deg || 0) + "°";
    case "velkn": return ((p.speed_ms || 0) / 0.514444).toFixed(1) + " kn";
    case "nav":   return navStatusName(p.navStatus);
    case "proa":  return p.hdgTrue >= 0 && Math.round(p.hdgTrue) !== Math.round(p.heading_deg || 0)
                    ? Math.round(p.hdgTrue) + "°" : "—";
    case "rot":   return p.rot != null ? p.rot.toFixed(1) + "°/min" : "—";
    case "estado": return p.on_ground ? "en tierra" : "en vuelo";
    case "act":   return (p.updated_at || "").slice(11, 19) + "Z";
    case "pos":   return null; // pos se pone en el título si hace falta
    default:      return null;
  }
}

// Llamado cada ~1s: mueve el popup anclado al track y refresca data-lv.
function tickSelCard() {
  const s = state.selCard;
  if (!s) return;
  const f = state.tracks.get(s.id);
  if (!f) { // el track expiró — cierra la ficha (3D: también suelta cámara+modelo)
    state.selCard = null;
    if (s.onExpire) s.onExpire();
    else if (s.popup) s.popup.remove();
    return;
  }
  const p = f.properties;
  const [lon, lat] = displayPos(p);
  if (s.popup) s.popup.setLngLat([lon, lat]);
  if (!s.el) return;
  for (const n of s.el.querySelectorAll("[data-lv]")) {
    const v = liveVal(n.dataset.lv, p);
    if (v != null) n.textContent = v;
  }
}

/* ---------- barcos: silueta genérica por tipo AIS ---------- */
// NO usamos fotos de stock por nombre — los nombres se repiten entre
// barcos distintos y mostrar otra nave es peor que una silueta honesta.

const VESSEL_TYPES = {
  cargo: "carga", tanker: "petrolero", pass: "pasajeros", fishing: "pesca",
  tug: "remolcador", naval: "naval", sail: "vela", other: "otro",
};

function vesselClass(t) {
  if (t === 35 || t === 55) return "naval"; // guerra + guardacostas/patrulleras
  if (t >= 60 && t <= 69) return "pass";
  if (t >= 70 && t <= 79) return "cargo";
  if (t >= 80 && t <= 89) return "tanker";
  if (t === 30) return "fishing";
  if (t === 31 || t === 32 || t === 52) return "tug";
  if (t === 36 || t === 37) return "sail";
  return "other";
}

function vesselTypeName(t) {
  const c = vesselClass(t);
  return c === "other" && t ? `tipo AIS ${t}` : VESSEL_TYPES[c];
}

// Silueta SVG de perfil, 120x36, color del barco.
function vesselSVGInner(t) {
  const C = "#38a5ff";
  const hull = `<path d="M4 26 L14 34 L106 34 L116 26 Z" fill="${C}" opacity=".85"/>`;
  const parts = {
    cargo: hull +
      `<rect x="30" y="18" width="14" height="8" fill="${C}" opacity=".7"/>` +
      `<rect x="46" y="18" width="14" height="8" fill="${C}" opacity=".55"/>` +
      `<rect x="62" y="18" width="14" height="8" fill="${C}" opacity=".7"/>` +
      `<rect x="92" y="8" width="12" height="18" fill="${C}"/><rect x="96" y="2" width="4" height="6" fill="${C}"/>`,
    tanker: hull +
      `<path d="M24 26 h64" stroke="${C}" stroke-width="3"/>` +
      `<path d="M30 22 v4 M56 22 v4 M82 22 v4" stroke="${C}" stroke-width="2"/>` +
      `<rect x="96" y="10" width="10" height="16" fill="${C}"/><rect x="100" y="4" width="3" height="6" fill="${C}"/>`,
    pass: hull +
      `<rect x="22" y="18" width="76" height="8" fill="${C}" opacity=".75"/>` +
      `<rect x="30" y="11" width="58" height="7" fill="${C}" opacity=".55"/>` +
      `<rect x="40" y="5" width="36" height="6" fill="${C}" opacity=".4"/>`,
    fishing: hull +
      `<rect x="86" y="12" width="12" height="14" fill="${C}"/>` +
      `<path d="M88 12 L34 2" stroke="${C}" stroke-width="2"/>` +
      `<path d="M88 12 L60 26" stroke="${C}" stroke-width="1.5" opacity=".6"/>`,
    tug: hull +
      `<rect x="56" y="8" width="34" height="18" fill="${C}"/><rect x="70" y="2" width="6" height="6" fill="${C}"/>`,
    naval: hull +
      `<rect x="50" y="12" width="16" height="14" fill="${C}"/>` +
      `<path d="M58 12 L58 3 M58 5 L68 5" stroke="${C}" stroke-width="2"/>` +
      `<path d="M34 26 L24 18 M24 18 h-8" stroke="${C}" stroke-width="2.5"/>`,
    sail: hull +
      `<path d="M60 26 L60 4 L80 26 Z" fill="${C}" opacity=".7"/>` +
      `<path d="M58 26 L58 8 L40 26 Z" fill="${C}" opacity=".45"/>`,
    other: hull + `<rect x="52" y="12" width="22" height="14" fill="${C}"/>`,
  };
  return `<svg viewBox="0 0 120 36" style="width:100%;height:56px;display:block">` +
    (parts[vesselClass(t)] || parts.other) + `</svg>` +
    `<div class="pp-credit">silueta genérica · ${vesselTypeName(t)}</div>`;
}

function vesselSVG(t) {
  return `<div class="pp-media">${vesselSVGInner(t)}</div>`;
}

// Slot de foto: el endpoint devuelve {url,credit} JSON (o 204) —
// hydratePhotos lo rellena tras montar la ficha. `fallback` es HTML que
// permanece si no hay foto (ej. la silueta de barco).
function photoHTML(query, keep, fallback, direct) {
  return `<div class="pp-media" data-photo="${esc(query)}"${keep ? ` data-keep="1"` : ""}` +
    `${direct ? ` data-direct="${esc(direct)}"` : ""}>${fallback || ""}</div>`;
}

function tryImage(url) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => res(img.naturalWidth > 8); // placeholders suelen ser 1x1
    img.onerror = () => res(false);
    img.src = url;
  });
}

async function hydratePhotos(el) {
  for (const m of el.querySelectorAll(".pp-media[data-photo]")) {
    try {
      // 1º URL directa externa (marinetraffic CDN — solo accesible desde navegador)
      if (m.dataset.direct && await tryImage(m.dataset.direct)) {
        m.innerHTML = `<img src="${esc(m.dataset.direct)}" loading="lazy">` +
          `<div class="pp-credit">foto: marinetraffic</div>`;
        continue;
      }
      // 2º API propia (planespotters / wikidata verificado)
      const r = await fetch(m.dataset.photo);
      const d = r.ok ? await r.json() : null;
      if (d && d.url) {
        m.innerHTML = `<img src="${esc(d.url)}" loading="lazy" ` +
          `onerror="this.closest('.pp-media').innerHTML=''">` +
          `<div class="pp-credit">foto: ${esc(d.credit || "")}</div>`;
      } else if (!m.dataset.keep) m.remove();
    } catch { if (!m.dataset.keep) m.remove(); }
  }
}

/* ---------- enriquecimiento on-demand (api-ninjas, proxy /api/ninjas) ---------- */

// Punto único de enriquecimiento post-mount — elige por kind.
async function enrichPopup(el, p, coords) {
  if (!el || !p) return;
  el.dataset.sel = p.id; // marca: los enriches async abortan si la ficha cambió
  // seq: cada apertura incrementa — enriches viejos de LA MISMA ficha también
  // abortan (doble-click = 3 aperturas → sin esto se triplicaban las filas)
  const seq = (el._enrichSeq = (el._enrichSeq || 0) + 1);
  hydratePhotos(el);
  if (p.kind === "aircraft") { enrichAircraft(el, p, seq); enrichRoute(el, p, seq); }
  else if (p.kind === "vessel") {
    enrichVessel(el, p, seq);
    if (coords) enrichWeather(el, coords[1], coords[0], seq);
  }
  else if (p.kind === "news" && p.headline) enrichSentiment(el, p.headline, p, seq);
}

// true si la ficha ya fue reemplazada o re-abierta (carrera async)
function staleCard(el, p, seq) {
  return (el.dataset.sel && el.dataset.sel !== p.id) ||
         (seq != null && el._enrichSeq !== seq);
}

// Inserta un bloque identificado — REEMPLAZA el anterior en vez de acumular.
// (si dos resoluciones async sobreviven al guard, la segunda sustituye)
function blockRows(el, cls, rowsHTML) {
  el.querySelectorAll(`.${cls}`).forEach(n => n.remove());
  if (rowsHTML) el.insertAdjacentHTML("beforeend",
    `<div class="${cls}">${rowsHTML}</div>`);
}

// Perfil de registro del barco (vesselapi): tonelaje, año, puerto base…
async function enrichVessel(el, p, seq) {
  const mmsi = p.id.split(":")[1];
  if (!mmsi) return;
  try {
    const r = await fetch(`/api/vessel/${encodeURIComponent(mmsi)}`);
    if (!r.ok) return;
    const d = await r.json();
    const v = (d.vessels && d.vessels[0]) || d.vessel || d;
    if (!v || (!v.imo && !v.deadweight_tonnage && !v.country)) return;
    if (staleCard(el, p, seq)) return; // la ficha ya cambió de track
    const rows = [
      kv("imo", !p.imo && v.imo, null, "reg"),           // imo ya va en la ficha base
      kv("callsign", !p.callsign && v.call_sign, null, "reg"), // idem
      kv("registro", v.vessel_type || v.vessel_subtype, null, "reg"),
      // bandera de registro cuando el MID del MMSI no mapeó (raro)
      kv("bandera", !p.countryName && v.country ? `${v.country} (${v.country_code || ""})` : null, null, "reg"),
      kv("dwt", v.deadweight_tonnage ? `${Number(v.deadweight_tonnage).toLocaleString()} t` : null, null, "reg"),
      kv("gt", v.gross_tonnage ? `${Number(v.gross_tonnage).toLocaleString()} t` : null, null, "reg"),
      kv("año", v.year_built, null, "reg"), kv("puerto base", v.home_port, null, "reg"),
      kv("teu", v.teu ? Number(v.teu).toLocaleString() : null, null, "reg"),
      kv("eslora", !p.shipDims && v.length ? `${v.length} ${v.length_unit || "m"}` : null, null, "reg"), // dims ya van
      kv("manga", !p.shipDims && v.breadth ? `${v.breadth} ${v.breadth_unit || "m"}` : null, null, "reg"),
      kv("vel. máx", v.speed_observed_max ? `${Number(v.speed_observed_max).toFixed(1)} kn` : null, null, "reg"),
      kv("estado", v.operating_status, null, "reg"),
    ].join("");
    if (rows) {
      clearSrcRows(el, "reg"); // reemplazar en vez de acumular
      const grid = el.querySelector(".pp-grid");
      if (grid) grid.insertAdjacentHTML("beforeend", rows);
      else {
        const ib = el.querySelector(".ib-row:last-of-type");
        if (ib) ib.insertAdjacentHTML("afterend", `<div class="pp-grid">${rows}</div>`);
      }
    }
    enrichVesselPorts(el, p, seq, mmsi); // último puerto reportado
  } catch { /* sin key/red → silencio */ }
}

// Último evento de puerto (equivalente al "last port call" de MarineTraffic):
// "últ. puerto: Colombo LKCMB · zarpó 07-12 11:07Z"
async function enrichVesselPorts(el, p, seq, mmsi) {
  try {
    const r = await fetch(`/api/vessel/${encodeURIComponent(mmsi)}/events`);
    if (!r.ok) return;
    const d = await r.json();
    const ev = d.portEvent;
    if (!ev || !ev.port || !ev.port.name) return;
    if (staleCard(el, p, seq)) return;
    const act = ev.event === "Departure" ? "zarpó"
      : ev.event === "Arrival" ? "arribó" : ev.event;
    const when = (ev.timestamp || "").slice(5, 16).replace("T", " ") + "Z";
    const loc = `${ev.port.name}${ev.port.unlo_code ? " " + ev.port.unlo_code : ""}` +
      `${ev.port.country ? ", " + ev.port.country : ""}`;
    const grid = el.querySelector(".pp-grid");
    const row = kv("últ. puerto", `${loc} · ${act} ${when}`, null, "reg");
    if (grid) grid.insertAdjacentHTML("beforeend", row);
  } catch { /* sin datos → silencio */ }
}

// Avión: specs del tipo + aerolínea (prefijo ICAO del callsign) + logo.
async function enrichAircraft(el, p, seq) {
  if (p.icaoType) enrichAircraftCard(el, p, seq);
  const m = (p.callsign || "").toUpperCase().match(/^[A-Z]{3}/);
  if (!m) return;
  try {
    const r = await fetch(`/api/ninjas/airline?icao=${m[0]}`);
    if (!r.ok) return;
    const arr = await r.json();
    const a = Array.isArray(arr) ? arr[0] : arr;
    if (!a || !a.name) return;
    if (staleCard(el, p, seq)) return;
    const meta = el.querySelector(".popup-meta") ||
      el.querySelector(".ib-row:last-of-type");
    const logo = a.brandmark_url
      ? `<img class="pp-logo" src="${esc(a.brandmark_url)}" alt="" onerror="this.remove()">` : "";
    el.querySelectorAll(".pp-airline").forEach(n => n.remove()); // no duplicar
    if (meta) meta.insertAdjacentHTML("beforebegin",
      `<div class="pp-airline">${logo}<b>${esc(a.name)}</b>${a.country ? " · " + esc(a.country) : ""}</div>`);
  } catch { /* sin key/red → silencio */ }
}

// Specs del tipo de avión → filas extra en la ficha montada.
async function enrichAircraftCard(el, p, seq) {
  if (!el || !p.icaoType) return;
  try {
    const r = await fetch(`/api/ninjas/aircraft?icao=${encodeURIComponent(p.icaoType)}`);
    if (!r.ok) return;
    const arr = await r.json();
    const s = Array.isArray(arr) ? arr[0] : arr;
    if (!s) return;
    if (staleCard(el, p, seq)) return;
    const rows = [
      kv("modelo", s.model || s.name, null, "spec"), kv("fabricante", s.manufacturer, null, "spec"),
      kv("motores", s.engine_count ? `${s.engine_count}× ${s.engine_type || ""}`.trim() : s.engine_type, null, "spec"),
      kv("vel. máx", s.max_speed_knots ? `${s.max_speed_knots} kt` : null, null, "spec"),
      kv("crucero", s.cruise_speed_knots ? `${s.cruise_speed_knots} kt` : null, null, "spec"),
      kv("alcance", s.range_nautical_miles ? `${s.range_nautical_miles} nm` : null, null, "spec"),
      kv("techo", s.ceiling_ft ? `${s.ceiling_ft} ft` : null, null, "spec"),
    ].join("");
    if (!rows) return;
    clearSrcRows(el, "spec"); // reemplazar en vez de acumular
    const grid = el.querySelector(".pp-grid");
    if (grid) grid.insertAdjacentHTML("beforeend", rows);
    else {
      const ib = el.querySelector(".ib-row:last-of-type");
      if (ib) ib.insertAdjacentHTML("afterend", `<div class="pp-grid">${rows}</div>`);
    }
  } catch { /* sin key/red → silencio */ }
}

// Ruta del vuelo (origen → destino, OpenSky vía /api/aircraft/{id}/route)
// — compartida 2D/3D: antes solo existía en la ficha 3D (ib-route).
async function enrichRoute(el, p, seq) {
  if (!p.id.startsWith("icao:")) return;
  try {
    const r = await fetch(`/api/aircraft/${encodeURIComponent(p.id)}/route`);
    if (!r.ok) return;
    const rt = await r.json();
    if (!rt || (!rt.origin && !rt.destination)) return;
    const [o, d] = await Promise.all([
      rt.origin ? airportInfo(rt.origin) : { label: "?", iata: "" },
      rt.destination ? airportInfo(rt.destination) : { label: "?", iata: "" },
    ]);
    if (staleCard(el, p, seq)) return;
    const link = a => a.iata
      ? `<a href="https://www.flightradar24.com/airport/${encodeURIComponent(a.iata.toLowerCase())}" target="_blank" rel="noopener">${esc(a.label)} ↗</a>`
      : esc(a.label);
    el.querySelectorAll(".pp-route").forEach(n => n.remove());
    const meta = el.querySelector(".popup-meta");
    if (meta) meta.insertAdjacentHTML("beforebegin",
      `<div class="pp-route">${link(o)} → ${link(d)}</div>`);
  } catch { /* sin ruta */ }
}

// Clima local en fichas de barco/cámara/aeropuerto.
async function enrichWeather(el, lat, lon, seq) {
  try {
    const r = await fetch(`/api/ninjas/weather?lat=${lat}&lon=${lon}`);
    if (!r.ok) return;
    const wx = await r.json();
    if (!wx || wx.temp == null) return;
    if (seq != null && el._enrichSeq !== seq) return; // ficha re-abierta
    const txt = `☁ ${Math.round(wx.temp)}°C · viento ${Math.round(wx.wind_speed)}km/h` +
      (wx.humidity != null ? ` · hum ${wx.humidity}%` : "");
    el.querySelectorAll(".pp-wx").forEach(n => n.remove()); // no duplicar
    el.insertAdjacentHTML("beforeend",
      `<div class="ib-row pp-wx" style="color:#7fc9ff">${esc(txt)}</div>`);
  } catch {}
}

/* ---------- capa METEO (premium): ficha de punto de grilla ---------- */

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
export function compass(deg) {
  return deg == null ? "—" : COMPASS[Math.round(deg / 22.5) % 16];
}

// pt = punto de grilla de meteo.js {wspd,wdir,gust,temp,rh,pres,wave*,cur*,sea}
function meteoPopupHTML(pt) {
  const fmt = (v, u, d = 0) => v == null ? "—" : v.toFixed(d) + u;
  const rows = [
    kv("viento", `${fmt(pt.wspd, " kn")} ${compass(pt.wdir)} (${Math.round(pt.wdir)}°)`),
    kv("ráfagas", pt.gust ? fmt(pt.gust, " kn") : null),
    kv("temp", pt.temp != null ? Math.round(pt.temp) + " °C" : null),
    kv("humedad", pt.rh != null ? Math.round(pt.rh) + " %" : null),
    kv("presión", pt.pres != null ? Math.round(pt.pres) + " hPa" : null),
  ];
  const sea = pt.sea ? [
    kv("ola", `${fmt(pt.waveH, " m", 1)} ${compass(pt.waveDir)} · ${fmt(pt.wavePer, " s", 0)}`),
    kv("swell", fmt(pt.swell, " m", 1)),
    kv("corriente", pt.curV != null ? `${fmt(pt.curV, " kn", 1)} ${compass(pt.curDir)}` : null),
  ] : [];
  return `<div class="popup-title"><i data-lucide="wind"></i> METEO${pt.sea ? " · MAR" : ""}</div>` +
    `<div class="pp-grid">${rows.concat(sea).join("")}</div>` +
    `<div class="popup-meta">open-meteo · ${pt.lat.toFixed(2)}, ${pt.lon.toFixed(2)}</div>`;
}

// Sentimiento del titular de una noticia → badge POS/NEU/NEG.
async function enrichSentiment(el, text, p, seq) {
  try {
    const r = await fetch(`/api/ninjas/sentiment?text=${encodeURIComponent(text.slice(0, 400))}`);
    if (!r.ok) return;
    const s = await r.json();
    if (!s || !s.sentiment) return;
    if (p && staleCard(el, p, seq)) return;
    const lbl = String(s.sentiment).toLowerCase();
    const color = lbl.startsWith("pos") ? "#4dd06a" : lbl.startsWith("neg") ? "#ff5a5a" : "#9fb2c8";
    el.querySelectorAll(".pp-sent").forEach(n => n.remove()); // no duplicar
    el.insertAdjacentHTML("beforeend",
      `<div class="ib-row pp-sent" style="color:${color};font-weight:700">sentimiento: ${esc(s.sentiment)}` +
      (s.score != null ? ` (${(+s.score).toFixed(2)})` : "") + `</div>`);
  } catch {}
}

// "LEMD" → {label, iata} — label "Madrid Barajas · Madrid (LEMD)".
async function airportInfo(icao) {
  try {
    const r = await fetch(`/api/ninjas/airport?icao=${encodeURIComponent(icao)}`);
    if (!r.ok) return { label: icao, iata: "" };
    const arr = await r.json();
    const a = Array.isArray(arr) ? arr[0] : arr;
    const label = a && a.name ? `${a.name}${a.city ? " · " + a.city : ""} (${icao})` : icao;
    return { label, iata: (a && a.iata) || "" };
  } catch { return { label: icao, iata: "" }; }
}

// Etiqueta con enlace a la página del aeropuerto en FlightRadar24.
async function airportLink(icao) {
  const a = await airportInfo(icao);
  if (!a.iata) return esc(a.label);
  return `<a href="https://www.flightradar24.com/airport/${encodeURIComponent(a.iata.toLowerCase())}" ` +
    `target="_blank" rel="noopener" style="color:#ffb020">${esc(a.label)} ↗</a>`;
}

function cameraPopupHTML(p) {
  // players embebibles (Windy u otros) se montan en iframe → timelapse/video vivo
  const emb = p.stream_url && /embed|player/i.test(p.stream_url);
  const media = emb
    ? `<iframe src="${esc(p.stream_url)}" style="width:100%;height:190px;border:0;border-radius:4px;margin-top:6px" allowfullscreen loading="lazy"></iframe>`
    : p.image_url
      ? `<img src="${esc(p.image_url)}" data-camimg="${esc(p.image_url)}" onerror="this.style.display='none'"/>`
      : "";
  const links = [
    p.stream_url && !emb ? `<a href="${esc(p.stream_url)}" target="_blank">stream ↗</a>` : "",
    p.image_url ? `<a href="${esc(p.image_url)}" target="_blank">snapshot ↗</a>` : "",
  ].filter(Boolean).join(" ");
  return `<div class="popup-title"><i data-lucide="cctv"></i> ${esc(p.name || p.id)}</div>` +
    `<div class="popup-meta">${esc(p.source)}${p.meta && p.meta.area ? " · " + esc(p.meta.area) : ""}\n${links}</div>${media}`;
}
/* ---------- SELECCIÓN docked ----------
   Toda ficha va al panel derecho — nada flota sobre el mapa.
   Con p (track) se vuelve ficha viva (data-lv + selCard); sin p es
   contenido estático (cámara, meteo, aeropuerto). */

function selectInDock(html, p, coords) {
  const box = document.getElementById("selbox");
  if (!box) return;
  box.innerHTML = html;
  // entrada tipo FR24: la ficha se desliza desde el borde del panel
  box.animate(
    [{ opacity: 0, transform: "translateX(16px)" },
     { opacity: 1, transform: "translateX(0)" }],
    { duration: 230, easing: "cubic-bezier(.22,.9,.3,1)" });
  document.getElementById("sec-sel")?.classList.remove("closed");
  if (p && p.id) {
    state.selCard = { el: box, id: p.id };
    enrichPopup(box, p, coords || [p._lon, p._lat]);
  } else {
    state.selCard = null;
    hydratePhotos(box);
  }
  window.lucide?.createIcons?.();
}

function clearSelection() {
  state.selCard = null;
  state.selectedTrack = null;
  const box = document.getElementById("selbox");
  if (box) box.innerHTML =
    '<div class="sel-empty">clickea un objeto del mapa o un resultado de búsqueda</div>';
}

export { trackPopupHTML, cameraPopupHTML, meteoPopupHTML, photoHTML, enrichPopup, enrichAircraftCard, enrichWeather, airportInfo, airportLink, vesselSVG, vesselSVGInner, tickSelCard, selectInDock, clearSelection };
