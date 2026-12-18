// analytics.js — vista ANALÍTICA (premium): KPIs + ECharts sobre /api/analytics.
// Serie temporal: hora×fuente desde track_history (ActivitySource del store).
// Desglose vivo: kind/país/militar desde el estado actual del store.
// La vista es un hijo más de #stage — mapa y globo quedan ocultos detrás.
import { state, KIND_COLOR } from "./state.js";
import { esc } from "./util.js";

// prefijo de track_id (lo escriben los conectores: "icao:", "ais:", …)
const SRC_LABEL = {
  icao: "aéreo", ais: "marítimo", sat: "satélite", usgs: "sismo",
  volcano: "volcán", eonet: "noticia", ti: "amenaza", atk: "ataque", ev: "tráfico",
};
const SRC_COLOR = {
  icao: "#ffb020", ais: "#38a5ff", sat: "#a78bfa", usgs: "#ff5a5a",
  volcano: "#ff8800", eonet: "#39f5df", ti: "#ff3b5c", atk: "#ff2244", ev: "#ff8c2a",
};
const KIND_LABEL = {
  aircraft: "aéreo", vessel: "marítimo", satellite: "satélite", quake: "sismo",
  volcano: "volcán", news: "noticia", event: "tráfico", threat: "amenaza", attack: "ataque",
};

const REFRESH_MS = 60000;
let _charts = [], _timer = null, _wired = false;

function axisStyle() {
  return {
    axisLine: { lineStyle: { color: "rgba(90,140,170,.35)" } },
    axisLabel: { color: "#9fb2c8", fontSize: 9 },
    splitLine: { lineStyle: { color: "rgba(60,110,140,.14)" } },
  };
}
const TT = {
  trigger: "axis",
  backgroundColor: "rgba(7,18,26,.94)", borderColor: "rgba(0,229,255,.3)",
  textStyle: { color: "#cfe8f5", fontSize: 10 },
};

function mkChart(el, opt) {
  const c = echarts.init(el, null, { renderer: "canvas" });
  c.setOption(Object.assign({
    backgroundColor: "transparent",
    textStyle: { color: "#9fb2c8", fontFamily: "ui-monospace, monospace", fontSize: 10 },
  }, opt));
  _charts.push(c);
  return c;
}

// activity[] {h,src,n} → series apiladas hora×fuente
function renderActivity(el, rows) {
  const hours = [...new Set(rows.map(r => r.h))].sort();
  const srcs = [...new Set(rows.map(r => r.src))].sort((a, b) => {
    const sa = rows.filter(r => r.src === a).reduce((s, r) => s + r.n, 0);
    const sb = rows.filter(r => r.src === b).reduce((s, r) => s + r.n, 0);
    return sb - sa; // fuente mayor primero en la pila
  });
  const val = new Map(rows.map(r => [r.h + "|" + r.src, r.n]));
  mkChart(el, {
    tooltip: TT,
    legend: { top: 0, textStyle: { color: "#9fb2c8", fontSize: 9 }, itemWidth: 10, itemHeight: 8 },
    grid: { left: 40, right: 10, top: 26, bottom: 22 },
    xAxis: Object.assign({
      type: "category", boundaryGap: false,
      data: hours.map(h => h.slice(11, 16)), // "HH:MM"
    }, axisStyle()),
    yAxis: Object.assign({ type: "value" }, axisStyle()),
    series: srcs.map(s => ({
      name: SRC_LABEL[s] || s, type: "line", stack: "a", symbol: "none",
      lineStyle: { width: 1 }, areaStyle: { opacity: .55 },
      itemStyle: { color: SRC_COLOR[s] || "#7fc9ff" },
      data: hours.map(h => val.get(h + "|" + s) || 0),
    })),
  });
}

function renderKind(el, byKind) {
  mkChart(el, {
    tooltip: { ...TT, trigger: "item" },
    legend: { bottom: 0, textStyle: { color: "#9fb2c8", fontSize: 9 }, itemWidth: 10, itemHeight: 8 },
    series: [{
      type: "pie", radius: ["42%", "68%"], center: ["50%", "44%"],
      label: { color: "#cfe8f5", fontSize: 9, formatter: "{b}\n{c}" },
      itemStyle: { borderColor: "#07121a", borderWidth: 1 },
      data: Object.entries(byKind || {}).sort((a, b) => b[1] - a[1])
        .map(([k, n]) => ({
          name: KIND_LABEL[k] || k, value: n,
          itemStyle: { color: KIND_COLOR[k] || "#8fa" },
        })),
    }],
  });
}

function renderCountries(el, countries) {
  const top = Object.entries(countries || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  mkChart(el, {
    tooltip: { ...TT, trigger: "item" },
    grid: { left: 8, right: 30, top: 6, bottom: 6, containLabel: true },
    xAxis: Object.assign({ type: "value" }, axisStyle()),
    yAxis: Object.assign({
      type: "category", inverse: true,
      data: top.map(([c]) => c.length > 18 ? c.slice(0, 17) + "…" : c),
    }, axisStyle()),
    series: [{
      type: "bar", barWidth: 10,
      itemStyle: { color: "rgba(0,229,255,.55)", borderRadius: [0, 3, 3, 0] },
      label: { show: true, position: "right", color: "#9fb2c8", fontSize: 9 },
      data: top.map(([, n]) => n),
    }],
  });
}

function render(j) {
  const el = document.getElementById("analytics");
  _charts.forEach(c => c.dispose()); _charts = [];
  const live = j.live || {};
  const upd = new Date(j.at || Date.now());
  el.innerHTML = `
    <div class="an-wrap">
      <div class="an-head">
        <i data-lucide="chart-column"></i>
        <span class="an-title">ANALÍTICA</span>
        <span class="an-sub">actividad últimas ${j.hours}h · histórico track_history</span>
        <span class="an-sp"></span>
        <span class="an-upd">actualizado ${upd.toISOString().slice(11, 19)}Z</span>
        <button id="an-refresh" class="an-btn" title="actualizar"><i data-lucide="refresh-cw"></i></button>
      </div>
      <div class="an-kpis">
        <div class="an-kpi"><b>${(live.total || 0).toLocaleString()}</b><span>tracks activos</span></div>
        <div class="an-kpi"><b class="k-mil">${(live.military || 0).toLocaleString()}</b><span>militares</span></div>
        <div class="an-kpi"><b>${(live.naval || 0).toLocaleString()}</b><span>naval</span></div>
        <div class="an-kpi"><b>${(j.cameras || 0).toLocaleString()}</b><span>cámaras</span></div>
        <div class="an-kpi"><b>${Object.keys(live.countries || {}).length}</b><span>países</span></div>
      </div>
      <div class="an-grid">
        <div class="an-card an-act"><h4>ACTIVIDAD <span>fixes/hora × fuente</span></h4><div id="an-ch-act" class="an-chart"></div></div>
        <div class="an-card"><h4>POR TIPO</h4><div id="an-ch-kind" class="an-chart"></div></div>
        <div class="an-card"><h4>TOP PAÍSES</h4><div id="an-ch-cty" class="an-chart"></div></div>
      </div>
    </div>`;
  window.lucide?.createIcons?.();
  const act = document.getElementById("an-ch-act");
  if (j.activity && j.activity.length) renderActivity(act, j.activity);
  else act.innerHTML = `<div class="an-empty">sin histórico aún — se agrega desde el arranque del servicio</div>`;
  renderKind(document.getElementById("an-ch-kind"), live.by_kind);
  renderCountries(document.getElementById("an-ch-cty"), live.countries);
  document.getElementById("an-refresh").addEventListener("click", showAnalytics);
}

async function showAnalytics() {
  const el = document.getElementById("analytics");
  if (!el || state.view !== "analytics") return;
  let j;
  try {
    const r = await fetch("/api/analytics?h=24");
    if (!r.ok) { el.innerHTML = `<div class="an-empty">HTTP ${r.status} — requiere sesión premium</div>`; return; }
    j = await r.json();
  } catch { el.innerHTML = `<div class="an-empty">sin conexión</div>`; return; }
  render(j);
  if (!_timer) _timer = setInterval(() => {
    if (state.view === "analytics") showAnalytics(); else hideAnalytics();
  }, REFRESH_MS);
}

function hideAnalytics() {
  if (_timer) { clearInterval(_timer); _timer = null; }
  _charts.forEach(c => c.dispose()); _charts = [];
}

function initAnalytics() {
  if (_wired) return; _wired = true;
  window.addEventListener("resize", () => _charts.forEach(c => c.resize()));
  // logout con la vista abierta → ui.js ya devuelve al mapa; esto libera charts
  window.addEventListener("ojo:auth", e => { if (!e.detail.authed) hideAnalytics(); });
}

export { initAnalytics, showAnalytics, hideAnalytics };
