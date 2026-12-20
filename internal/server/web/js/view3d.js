// view3d.js — globo Cesium: BillboardCollection/PointPrimitive + trails + arcos.
import { state, visible, passesFilter, KIND_COLOR, altExag } from "./state.js";
import { displayPos } from "./motion.js";
import { esc, flagImg } from "./util.js";
import { iconCanvas3D, classifyAircraft } from "./icons.js";
import { photoHTML, enrichPopup, airportInfo, vesselSVGInner, clearSelection } from "./popup.js";

/* ---------- vista 3D Cesium ---------- */

// Basemap oscuro para el globo: Mapbox dark (con token) o CARTO dark.

function darkProvider() {
  const url = state.cfg.mapboxToken
    ? `https://api.mapbox.com/styles/v1/mapbox/dark-v11/tiles/256/{z}/{x}/{y}@2x?access_token=${state.cfg.mapboxToken}`
    : "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}";
  return new Cesium.UrlTemplateImageryProvider({
    url,
    credit: state.cfg.mapboxToken ? "© Mapbox" : "© Esri © OSM",
    maximumLevel: 22,
  });
}

async function init3D() {
  if (state.cfg.cesiumIonToken) Cesium.Ion.defaultAccessToken = state.cfg.cesiumIonToken;
  // Basemap satelital: Esri World Imagery (HTTPS, CORS ok). ion #3954 da
  // 404 con este token y el asset #2 (Bing Aerial) va por http://virtualearth
  // sin cabeceras CORS — el navegador lo bloquea entero. Respaldo: oscuro.
  let provider = null;
  try {
    provider = await Cesium.ArcGisMapServerImageryProvider.fromUrl(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer");
  } catch (e) { console.warn("esri imagery falló", e); }
  if (!provider) provider = darkProvider();
  state.viewer = new Cesium.Viewer("cesium3d", {
    baseLayer: new Cesium.ImageryLayer(provider),
    baseLayerPicker: false, geocoder: false, timeline: false, animation: false,
    infoBox: false, // usamos nuestro panel propio
    sceneModePicker: true, navigationHelpButton: false,
  });
  state.viewer.scene.globe.enableLighting = false;
  // globo oscuro mientras los tiles del basemap llegan (evita el vacío gris
  // con objetos "flotando" — estética intencional en vez de placeholder)
  state.viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#020813");
  // atenuar la base satelital para que el tráfico resalte
  const base = state.viewer.imageryLayers.get(0);
  if (base) { base.brightness = 0.42; base.saturation = 0.6; base.contrast = 1.15; }

  // colecciones primitivas — la vía rápida de Cesium para ~30k items
  // (una sola draw call por colección vs Entity con overhead por-entidad)
  primB = state.viewer.scene.primitives.add(new Cesium.BillboardCollection());
  primL = state.viewer.scene.primitives.add(new Cesium.LabelCollection());
  primP = state.viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());

  // clic en primitiva → panel de identificación (bandera, ruta, telemetría)
  const handler = new Cesium.ScreenSpaceEventHandler(state.viewer.scene.canvas);
  const pickTrack = (pos) => {
    const picked = state.viewer.scene.pick(pos, 12, 12);
    const obj = picked && (picked.primitive || picked.id);
    const entId = obj && obj.id;
    if (typeof entId !== "string") return null;
    const tid = entId.startsWith("trk:") ? entId.slice(4)
              : entId.startsWith("selmodel:") ? entId.slice(9) : null;
    return tid ? state.tracks.get(tid) || null : null;
  };
  // GEV: seleccionar = adquisición instantánea — attachSelModel engancha
  // trackedEntity + viewFrom dentro de showInfoPanel. Sin flyTo: la cámara
  // queda pegada al objeto cada frame, imposible que aterrice en sitio stale.
  const selectSel = (f) => { if (f) showInfoPanel(f); };
  handler.setInputAction((click) => {
    // tolerancia 12px — el billboard de 18px es difícil de pinchar
    const f = pickTrack(click.position);
    if (f) selectSel(f);
    else hideInfoPanel(); // suelta la cámara EN SITIO (trackedEntity=undefined)
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
  // doble clic en otro objeto → cambia la persecución al nuevo (mismo camino)
  handler.setInputAction((click) => {
    const f = pickTrack(click.position);
    if (f) selectSel(f);
  }, Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  // Cesium por defecto persigue entidades al doble clic — lo manejamos nosotros
  state.viewer.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);

  // driver del modelo seleccionado: modelMatrix/scale/show por frame (GEV)
  state.viewer.scene.preUpdate.addEventListener(updateSelModel);

  // governor de render (técnica GEV): en idle repinta ~2fps en vez de 60 —
  // nuestros timers llaman requestRender() tras mutar primitivas.
  state.viewer.scene.requestRenderMode = true;
  state.viewer.scene.maximumRenderTimeChange = 0.5;
}

// Primitivas de alto volumen (30k+) — Entity sigue para overlays (rastro seleccionado, anillos geofence)

let primB = null, primL = null, primP = null;

const primMap = new Map();  // trackID -> {b, l, _ll0.._hd, _lbl}

const primCams = new Map(); // camID -> point

/* ---------- panel de identificación (3D) ---------- */

function showInfoPanel(f) {
  const p = f.properties;
  const box = document.getElementById("selbox");
  // foto de la ficha: aeronave → planespotters (por ICAO24), barco → wikimedia
  let photo = "";
  if (p.kind === "aircraft") {
    const icao = (p.id.split(":")[1] || "").toLowerCase();
    if (icao) photo = photoHTML(`/api/photo?icao=${icao}${p.reg ? "&reg=" + encodeURIComponent(p.reg) : ""}${p.icaoType ? "&type=" + encodeURIComponent(p.icaoType) : ""}`);
  } else if (p.kind === "vessel") {
    const mmsi = p.id.split(":")[1] || "";
    // foto verificada por MMSI/IMO en Wikidata (el CDN de MT murió)
    photo = photoHTML(
      `/api/photo?mmsi=${encodeURIComponent(mmsi)}${p.imo ? "&imo=" + encodeURIComponent(p.imo) : ""}`,
      true, vesselSVGInner(p.shipType));
  }
  const rows = [
    p.callsign ? `<div class="ib-title">${esc(p.callsign)}</div>` : "",
    photo,
    `<div class="ib-row">${esc(p.id)} · ${esc(p.source)}</div>`,
    p.emerg ? `<div class="ib-row" style="color:#ff2dd0;font-weight:700">🚨 ${esc(p.emerg)} · squawk ${esc(p.squawk)}</div>` : "",
    p.countryName ? `<div class="ib-row">${flagImg(p)} ${esc(p.countryName)}</div>` : "",
    `<div class="ib-row">alt <b data-lv="alt">${Math.round(p.alt_m || 0)}m</b> · vel <b data-lv="vel">${(p.speed_ms || 0).toFixed(1)}m/s</b> · rumbo <b data-lv="rumbo">${Math.round(p.heading_deg || 0)}°</b></div>`,
    p.reg ? `<div class="ib-row">reg: ${esc(p.reg)}</div>` : "",
    p.icaoType ? `<div class="ib-row">tipo: ${esc(p.icaoType)}</div>` : "",
    p.squawk ? `<div class="ib-row">squawk: ${esc(p.squawk)}</div>` : "",
    p.military ? `<div class="ib-row" style="color:#ff6b5e">⚠ MILITAR</div>` : "",
    p.shipName ? `<div class="ib-row">barco: ${esc(p.shipName)}</div>` : "",
    p.imo ? `<div class="ib-row">imo: ${esc(String(p.imo))}</div>` : "",
    p.shipDest ? `<div class="ib-row">destino: ${esc(p.shipDest)}</div>` : "",
    p.shipDims ? `<div class="ib-row">dims: ${esc(p.shipDims)} m</div>` : "",
    p.eta ? `<div class="ib-row">eta: ${esc(p.eta)}</div>` : "",
    `<div class="ib-row" id="ib-route">ruta: consultando…</div>`,
  ].filter(Boolean).join("");
  box.innerHTML = `<button class="ib-x">×</button>` + rows;
  box.animate( // entrada tipo FR24 — misma firma que selectInDock (2D)
    [{ opacity: 0, transform: "translateX(16px)" },
     { opacity: 1, transform: "translateX(0)" }],
    { duration: 230, easing: "cubic-bezier(.22,.9,.3,1)" });
  box.querySelector(".ib-x").addEventListener("click", hideInfoPanel);
  document.getElementById("sec-sel")?.classList.remove("closed");
  // ficha viva — tickSelCard refresca; onExpire suelta cámara+modelo si expira
  state.selCard = { el: box, id: p.id, onExpire: hideInfoPanel };
  attachSelModel(p.id); // modelo 3D real que sigue al track
  enrichPopup(box, p, f.geometry && f.geometry.coordinates); // specs/clima (api-ninjas)
  highlight3DTrail(f); // rastro live al instante
  // upgrade: histórico completo del servidor
  fetch(`/api/tracks/${encodeURIComponent(p.id)}/history?limit=300`)
    .then(r => r.json())
    .then(feat => {
      // resolvió tarde y ya se seleccionó otro track → no pintar rastro ajeno
      if (!state.selCard || state.selCard.id !== p.id) return;
      const c = feat && feat.geometry && feat.geometry.coordinates;
      if (!c || c.length < 2 || !state.viewer) return;
      clearSelTrail3D();
      const exag = altExag(p.kind);
      selTrail3D.push(state.viewer.entities.add({
        polyline: {
          positions: c.map(pt => Cesium.Cartesian3.fromDegrees(pt[0], pt[1], (pt[2] || 0) * exag)),
          width: 3,
          material: Cesium.Color.fromCssColorString("#00e0ff").withAlpha(0.9),
        },
      }));
    })
    .catch(() => {});
  loadRoute(p.id, async rt => {
    const el = document.getElementById("ib-route");
    if (!el || box.dataset.sel !== p.id) return; // ficha ya cambió de track
    const [o, d] = await Promise.all([
      rt.origin ? airportInfo(rt.origin) : { label: "?", iata: "" },
      rt.destination ? airportInfo(rt.destination) : { label: "?", iata: "" },
    ]);
    const link = (a) => a.iata
      ? `<a href="https://www.flightradar24.com/airport/${encodeURIComponent(a.iata.toLowerCase())}" target="_blank" rel="noopener" style="color:#ffb020">${esc(a.label)} ↗</a>`
      : esc(a.label);
    el.innerHTML = `ruta: ${link(o)} → ${link(d)}`;
  });
}

let trailsCol = null, selTrail3D = [];

function clearSelTrail3D() {
  if (state.viewer) for (const e of selTrail3D) state.viewer.entities.remove(e);
  selTrail3D = [];
}

const TRAIL3D_MAT = {};

function trail3DMat(kind) {
  if (!TRAIL3D_MAT[kind]) {
    const c = kind === "vessel" ? "#4fc3f7" : kind === "satellite" ? "#a78bfa" : "#ffb020";
    TRAIL3D_MAT[kind] = Cesium.Material.fromType("Color",
      { color: Cesium.Color.fromCssColorString(c).withAlpha(0.4) });
  }
  return TRAIL3D_MAT[kind];
}

function rebuild3DTrails() {
  if (!state.viewer) return;
  if (!trailsCol) {
    trailsCol = new Cesium.PolylineCollection();
    state.viewer.scene.primitives.add(trailsCol);
  }
  trailsCol.removeAll();
  const camAlt = state.viewer.camera.positionCartographic?.height ?? 0;
  for (const [id, segs] of state.trails) {
    const trk = state.tracks.get(id);
    if (!trk || !segs.length || !passesFilter(trk.properties)) continue;
    const kind = trk.properties.kind;
    // LOD igual que los billboards: barcos solo cuando la cámara está cerca
    if (kind === "vessel" && camAlt >= 15e6) continue;
    const exag = altExag(kind);
    // trail termina en posición predicha (ver trails 2D)
    const p = trk.properties;
    const lines = segs.map(s => s.slice());
    if (kind === "aircraft" || kind === "vessel" || kind === "satellite") {
      const [plon, plat] = displayPos(p);
      lines[lines.length - 1].push([plon, plat, p.alt_m || 0]);
    }
    for (const seg of lines) {
      if (seg.length < 2) continue;
      trailsCol.add({
        positions: seg.map(c => Cesium.Cartesian3.fromDegrees(c[0], c[1], (c[2] || 0) * exag)),
        width: 0.85,
        material: trail3DMat(kind),
        arcType: Cesium.ArcType.GEODESIC, // geodésico — no atraviesa el globo
      });
    }
  }
  // arcos de ataque 3D: atacante → nuestra IP (parábola sobre la superficie)
  for (const f of state.tracks.values()) {
    const p = f.properties;
    if (p.kind !== "attack" || !visible.attack || !p.dstLat || !p.dstLon) continue;
    trailsCol.add({
      positions: attackArc(p._lon ?? p.lon, p._lat ?? p.lat, p.dstLon, p.dstLat),
      width: 2,
      material: Cesium.Material.fromType("Color",
        { color: Cesium.Color.fromCssColorString("#ff2244").withAlpha(0.85) }),
      arcType: Cesium.ArcType.NONE, // ya muestreado como arco elevado
    });
  }
}

// arco elevado atacante→host: geodésico con altura parabólica (∝ distancia)
function attackArc(lon1, lat1, lon2, lat2) {
  const N = 24, pts = [];
  const dKm = Math.hypot((lon2 - lon1) * 111.32 * Math.cos(lat1 * Math.PI / 180),
                         (lat2 - lat1) * 111.32);
  const apex = Math.min(Math.max(dKm * 250, 80000), 900000); // m — techo del arco
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    pts.push(Cesium.Cartesian3.fromDegrees(
      lon1 + (lon2 - lon1) * t,
      lat1 + (lat2 - lat1) * t,
      Math.sin(Math.PI * t) * apex));
  }
  return pts;
}

// rastro grueso cyan del track seleccionado (como history-line en 2D)

function highlight3DTrail(f) {
  clearSelTrail3D();
  if (!state.viewer) return;
  const p = f.properties;
  const segs = state.trails.get(p.id) || [];
  if (!segs.length) return;
  const exag = altExag(p.kind);
  const lines = segs.map(s => s.slice());
  if (p.kind === "aircraft" || p.kind === "vessel" || p.kind === "satellite") {
    const [plon, plat] = displayPos(p);
    lines[lines.length - 1].push([plon, plat, p.alt_m || 0]);
  }
  for (const seg of lines) {
    if (seg.length < 2) continue;
    selTrail3D.push(state.viewer.entities.add({
      polyline: {
        positions: seg.map(c => Cesium.Cartesian3.fromDegrees(c[0], c[1], (c[2] || 0) * exag)),
        width: 3,
        material: Cesium.Color.fromCssColorString("#00e0ff").withAlpha(0.9),
      },
    }));
  }
}

/* ---------- selección con modelo 3D (port fiel de GEV) ----------
   GEV nunca hace flyTo a una selección: la entidad rastreada es un
   BILLBOARD puro (su esfera envolvente siempre está lista → el framing
   es instantáneo) y `viewer.trackedEntity` engancha la cámara al objeto
   con un viewFrom calibrado. El modelo glTF es un primitive SUELTO cuya
   modelMatrix se actualiza por frame — nunca un `model:` de entity
   (su esfera queda pendiente hasta que carga el glTF → framing impreciso).
   Deseleccionar solo suelta trackedEntity: la cámara se queda en sitio. */

const SEL_MODEL_GLB = {
  fastjet: "jet", uav: "mq9", helicopter: "bell206", quadjet: "airplane",
  widebody: "b789", turboprop: "atr72", bizjet: "citation2",
  light: "c172", glider: "c172", airliner: "airplane",
};
// radios nativos aprox. por archivo glb (semilongitud en metros)
const MODEL_NATIVE_R = {
  airplane: 35, b789: 33, atr72: 17, bell206: 6, c172: 5,
  citation2: 8, jet: 8, mq9: 7, ship: 80,
};
const TRACKED_MIN_PX = 40;   // GEV: piso de Cesium — el modelo se agranda hasta 40px
const TRACKED_MAX_PX = 200;  // GEV TRACKED_MODEL_MAX_PX — tope al acercar
const REGIME_ENTER_M = 150e3;   // cámara <150km → modelo activo
const REGIME_EXIT_M = 172.5e3;  // histéresis — no parpadea en el límite

let selModelEnt = null;   // entity ancla (billboard — esfera siempre lista)
let selModelPrim = null;  // Cesium.Model primitive suelto
let selModelId = null;
let selModelNativeR = 30;
let selModelGen = 0;      // mata cargas glb obsoletas
let selRegime = false;    // latch de régimen (histéresis)
let selCamCtl = null;     // ajustes del controlador guardados mientras se sigue
const _selHpr = new Cesium.HeadingPitchRoll();
const _selMtx = new Cesium.Matrix4();

function modelUrlFor(p) {
  if (p.kind === "aircraft") return "/models/" + (SEL_MODEL_GLB[classifyAircraft(p)] || "airplane") + ".glb";
  if (p.kind === "vessel") return "/models/ship.glb";
  return null;
}

function selModelCartesian(id) {
  const t = state.tracks.get(id);
  if (!t) return null;
  const p = t.properties;
  const [lon, lat] = displayPos(p);
  const alt = (p.alt_m || 0) * altExag(p.kind) + (p.kind === "vessel" ? 2 : 0);
  return { pos: Cesium.Cartesian3.fromDegrees(lon, lat, alt), p };
}

// true cuando el modelo real es el visual (billboard del ancla → transparente)
function selModelOwnsVisual() {
  return !!(selModelPrim && selModelPrim.show);
}

// Rango de encuadre GEV: alt*1.1+2500, clamp 3–30km — atrás y arriba (ENU).
function selFollowRangeM(p) {
  return Math.min(Math.max((p.alt_m || 1500) * 1.1 + 2500, 3000), 30000);
}

function attachSelModel(id) {
  releaseSelModel();
  const f = state.tracks.get(id);
  if (!f) return;
  const p = f.properties;
  const url = modelUrlFor(p);
  selModelId = id;
  const iconKind = p.kind === "aircraft"
    ? `ac-${p.acClass || "airliner"}-amber` : p.kind;
  // Ancla: billboard siempre SHOWN → esfera envolvente lista en el primer
  // frame → el trackedEntity encuadra al instante (si fuera un model: de
  // entity, la esfera queda pendiente del glTF y el framing se va a otro lado)
  selModelEnt = state.viewer.entities.add({
    id: "selmodel:" + id,
    position: new Cesium.CallbackProperty(() => {
      const r = selModelCartesian(id);
      return r ? r.pos : Cesium.Cartesian3.ZERO;
    }, false),
    // ENU fuerza el marco local (GEV evita oscilación AUTO↔velocity). El enum
    // no existe en el build 1.121 vendored — si falta, Cesium usa AUTO.
    trackingReferenceFrame: Cesium.TrackingReferenceFrame &&
      Cesium.TrackingReferenceFrame.ENU,
    billboard: {
      image: iconCanvas3D(iconKind),
      width: 26, height: 26,
      // cian cuando el billboard ES el visual; transparente cuando el modelo
      // lo toma (nunca show=false — el framing necesita la esfera siempre)
      color: new Cesium.CallbackProperty(() =>
        selModelOwnsVisual()
          ? Cesium.Color.CYAN.withAlpha(0) : Cesium.Color.CYAN, false),
      scaleByDistance: new Cesium.NearFarScalar(1000, 3.0, 8e6, 0.5),
      alignedAxis: Cesium.Cartesian3.ZERO,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      rotation: new Cesium.CallbackProperty(() => {
        const t = state.tracks.get(id);
        return t ? Cesium.Math.toRadians(
          -(t.properties._hdg ?? t.properties.heading_deg ?? 0)) : 0;
      }, false),
    },
  });
  const range = selFollowRangeM(p);
  selModelEnt.viewFrom = new Cesium.Cartesian3(0, -range * 0.8, range * 0.55);
  // zoom estable mientras se sigue (GEV acquireStableTrackedZoom)
  const ctl = state.viewer.scene.screenSpaceCameraController;
  selCamCtl = { iz: ctl.inertiaZoom, mz: ctl.minimumZoomDistance };
  ctl.inertiaZoom = 0;
  ctl.minimumZoomDistance = Math.max(selCamCtl.mz, 150);
  // Adquisición INSTANTÁNEA — sin flyTo. trackedEntity + viewFrom coloca la
  // cámara detrás-arriba y la pega al objeto cada frame.
  state.viewer.camera.cancelFlight();
  state.viewer.trackedEntity = selModelEnt;
  if (url) loadSelModel(id, url, p);
  state.viewer.scene.maximumRenderTimeChange = 0; // render continuo → suave
  state.dirty3D = true;
}

function loadSelModel(id, url, p) {
  const gen = ++selModelGen;
  const mil = (p.kind === "aircraft" && p.military) || p.naval;
  Cesium.Model.fromGltfAsync({
    url, asynchronous: false,
    minimumPixelSize: TRACKED_MIN_PX, // el piso lo escala Cesium — siempre ≥40px
    scale: 1,
    colorBlendMode: Cesium.ColorBlendMode.MIX,
    colorBlendAmount: mil ? 0.45 : 0.55,
    color: mil ? Cesium.Color.ORANGE : Cesium.Color.CYAN,
    id: "selmodel:" + id, // click en el propio modelo → no deselecciona
  }).then(m => {
    if (gen !== selModelGen || !state.viewer) { try { m.destroy(); } catch {} return; }
    m.show = false; // el driver lo enseña una vez colocado
    selModelPrim = m;
    selModelNativeR = MODEL_NATIVE_R[url.match(/\/(\w+)\.glb$/)?.[1]] || 30;
    state.viewer.scene.primitives.add(m);
  }).catch(() => { /* sin asset → el billboard del ancla queda de visual */ });
}

// Driver por frame — enganchado a scene.preUpdate en init3D.
function updateSelModel() {
  const prim = selModelPrim;
  if (!prim || !selModelId || !state.viewer) return;
  // régimen por altitud de cámara con histéresis (GEV: <150km on, >172.5km off)
  const camAlt = state.viewer.camera.positionCartographic?.height ?? 0;
  selRegime = selRegime ? camAlt < REGIME_EXIT_M : camAlt < REGIME_ENTER_M;
  const r = selModelCartesian(selModelId);
  if (!selRegime || !r) { prim.show = false; return; }
  _selHpr.heading = Cesium.Math.toRadians(((r.p._hdg ?? r.p.heading_deg) || 0) + 180);
  _selHpr.pitch = 0; _selHpr.roll = 0;
  Cesium.Transforms.headingPitchRollToFixedFrame(
    r.pos, _selHpr, Cesium.Ellipsoid.WGS84, undefined, prim.modelMatrix);
  if (!prim.ready) return;
  // tope de diámetro proyectado (GEV trackedModelScaleForPixelCap): solo
  // recorta si el modelo dominaría el viewport — jamás agranda a mano
  const range = Math.max(1, Cesium.Cartesian3.distance(
    state.viewer.camera.positionWC, r.pos));
  const fovy = state.viewer.camera.frustum.fovy || Math.PI / 3;
  const focalPx = state.viewer.scene.canvas.clientHeight / (2 * Math.tan(fovy / 2));
  const projPx = (2 * selModelNativeR * focalPx) / range;
  prim.scale = projPx > TRACKED_MAX_PX ? TRACKED_MAX_PX / projPx : 1;
  prim.show = true;
}

function releaseSelModel() {
  selModelGen++; // cualquier carga glb en vuelo resuelve a no-op
  if (selModelPrim && state.viewer) {
    try { state.viewer.scene.primitives.remove(selModelPrim); } catch {}
  }
  selModelPrim = null;
  if (state.viewer && selModelEnt) {
    // soltar trackedEntity NO mueve la cámara — Cesium la deja en sitio (GEV)
    if (state.viewer.trackedEntity === selModelEnt)
      state.viewer.trackedEntity = undefined;
    state.viewer.entities.remove(selModelEnt);
  }
  selModelEnt = null; selModelId = null; selRegime = false;
  if (selCamCtl && state.viewer) {
    const ctl = state.viewer.scene.screenSpaceCameraController;
    ctl.inertiaZoom = selCamCtl.iz; ctl.minimumZoomDistance = selCamCtl.mz;
    selCamCtl = null;
  }
  if (state.viewer) state.viewer.scene.maximumRenderTimeChange = 0.5;
  state.dirty3D = true;
}

function hideInfoPanel() {
  clearSelection();
  releaseSelModel();
  clearSelTrail3D();
}

async function loadRoute(id, cb) {
  if (!id.startsWith("icao:")) return;
  try {
    const r = await fetch(`/api/aircraft/${encodeURIComponent(id)}/route`);
    if (!r.ok) return;
    const j = await r.json();
    cb(j);
  } catch { /* sin ruta */ }
}

// 10km reales ≈ invisibles a escala planeta (0.15% del radio). Todos los
// trackers exageran altura para que sea perceptible — infobox muestra la real.

function move3D() {
  if (!state.is3d || !state.viewer || !primMap || primMap.size === 0) return;
  for (const [id, ent] of primMap) {
    const f = state.tracks.get(id);
    if (!f || !ent.b.show) continue;
    const p = f.properties;
    const [plon, plat] = displayPos(p);
    const pos = Cesium.Cartesian3.fromDegrees(plon, plat, (p.alt_m || 0) * altExag(p.kind));
    ent.b.position = pos;
    if (ent.l) ent.l.position = pos;
  }
  state.viewer.scene.requestRender(); // governor: repinta tras mutar primitivas
}

function render3D() {
  if (!state.is3d || !state.viewer || !state.dirty3D || !primB) return;
  const now = Date.now();
  if (now - state._3dAt < 4000) return; // throttle: 30k items son caros
  state._3dAt = now;
  state.dirty3D = false;
  // LOD por altitud de cámara: lo que no se distingue no se crea ni se muestra.
  // 51k entidades × billboard+label = ~100k primitivas → frames de 1.5s.
  const camAlt = state.viewer.camera.positionCartographic?.height ?? 0;
  const lodVessel = camAlt < 15e6;  // barcos solo "cerca" — a global son sub-pixel
  const lodLabel = camAlt < 8e6;    // labels solo <8000km
  const seen = new Set();
  for (const f of state.tracks.values()) {
    const p = f.properties;
    const ent = primMap.get(p.id);
    // el ancla seleccionada reemplaza al icono de flota (GEV: bb.show=false)
    const show = passesFilter(p) &&
      (p.kind !== "vessel" || lodVessel) &&
      !(selModelEnt && p.id === selModelId);
    if (ent) {
      if (!show) { ent.b.show = false; if (ent.l) ent.l.show = false; continue; }
      ent.b.show = true;
      if (ent.l) ent.l.show = lodLabel;
      seen.add(p.id);
      const grounded = p.kind === "aircraft" && p.on_ground;
      const mil = (p.military || p.naval) && !grounded;
      const vname = p.emerg ? "emerg" : mil ? "red"
        : grounded ? "gray" : p.alt_m < 2000 ? "green" : "amber";
      const iconKind = p.kind === "aircraft"
        ? `ac-${p.acClass || "airliner"}-${vname}` : p.kind;
      const variant = p.kind === "vessel" && mil ? 1 : 0;
      const moved = ent._ll0 !== p.lon || ent._ll1 !== p.lat || ent._ll2 !== p.alt_m || ent._hd !== p.heading_deg;
      const varChanged = ent._var !== variant || ent._ik !== iconKind;
      // dead reckoning: la primitiva se mueve cada tick aunque el fix no cambie
      const [plon, plat] = displayPos(p);
      const pos = Cesium.Cartesian3.fromDegrees(plon, plat, (p.alt_m || 0) * altExag(p.kind));
      ent.b.position = pos;
      if (ent.l) ent.l.position = pos;
      if (!moved && !varChanged) continue;
      if (!ent.isPoint && varChanged) {
        ent.b.image = iconCanvas3D(iconKind, variant);
        ent._ik = iconKind;
      }
      ent._var = variant;
      ent._ll0 = p.lon; ent._ll1 = p.lat; ent._ll2 = p.alt_m; ent._hd = p.heading_deg;
      if (!ent.isPoint && (p.kind === "aircraft" || p.kind === "vessel"))
        ent.b.rotation = Cesium.Math.toRadians(-(p.heading_deg || 0));
      const alt = p.kind === "aircraft" && p.alt_m ? `\n${(p.alt_m / 1000).toFixed(1)}km` : "";
      const txt = (p.label3d || p.callsign || "") + alt;
      if (ent.l && ent._lbl !== txt) { ent.l.text = txt; ent._lbl = txt; }
      continue;
    }
    if (!show) continue;
    seen.add(p.id);
    const [plon, plat] = displayPos(p);
    const pos = Cesium.Cartesian3.fromDegrees(plon, plat, (p.alt_m || 0) * altExag(p.kind));
    const rot = Cesium.Math.toRadians(-(p.heading_deg || 0));
    const grounded = p.kind === "aircraft" && p.on_ground;
    const mil = (p.military || p.naval) && !grounded;
    const vname = p.emerg ? "emerg" : mil ? "red"
      : grounded ? "gray" : p.alt_m < 2000 ? "green" : "amber";
    const iconKind = p.kind === "aircraft"
      ? `ac-${p.acClass || "airliner"}-${vname}` : p.kind;
    const variant = p.kind === "vessel" && mil ? 1 : 0;
    // sismos = punto ∝ magnitud (estilo USGS); resto con billboard glyph
    const isPoint = p.kind === "quake" ||
      (p.kind !== "aircraft" && p.kind !== "vessel" && p.kind !== "event"
        && p.kind !== "volcano" && p.kind !== "news" && p.kind !== "satellite");
    let b;
    if (isPoint) {
      const isQ = p.kind === "quake";
      b = primP.add({
        id: "trk:" + p.id, position: pos,
        pixelSize: isQ ? Math.max(4, (p.magR || 5) * 1.6) : 5,
        color: Cesium.Color.fromCssColorString(
          isQ ? (p.magColor || "#ef4444")
            : p.emerg ? "#ff2dd0" : (KIND_COLOR[p.kind] || "#fff")),
        outlineColor: isQ && p.tsunami ? Cesium.Color.CYAN : Cesium.Color.BLACK,
        outlineWidth: 1,
      });
    } else {
      b = primB.add({
        id: "trk:" + p.id, position: pos,
        image: iconCanvas3D(iconKind, variant),
        width: p.kind === "aircraft" ? 18 : 16,
        height: p.kind === "aircraft" ? 18 : 16,
        rotation: p.kind === "aircraft" || p.kind === "vessel" ? rot : 0,
        alignedAxis: Cesium.Cartesian3.ZERO,
      });
    }
    const alt = p.kind === "aircraft" && p.alt_m ? `\n${(p.alt_m / 1000).toFixed(1)}km` : "";
    const ltxt = (p.label3d || p.callsign || "") + alt;
    let l = null;
    if (ltxt.trim() && lodLabel) {
      l = primL.add({
        id: "trk:" + p.id, position: pos, text: ltxt,
        font: "10px sans-serif", fillColor: Cesium.Color.WHITE,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        outlineColor: Cesium.Color.BLACK, outlineWidth: 3,
        pixelOffset: new Cesium.Cartesian2(0, -14),
        // labels solo a <3000km de cámara — a zoom global el layout es carísimo
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0.0, 3.0e6),
      });
    }
    primMap.set(p.id, { b, l, isPoint, _var: variant, _ik: iconKind, _ll0: p.lon, _ll1: p.lat, _ll2: p.alt_m, _hd: p.heading_deg, _lbl: ltxt });
  }
  for (const [id, ent] of primMap) {
    if (!seen.has(id)) {
      (ent.isPoint ? primP : primB).remove(ent.b);
      if (ent.l) primL.remove(ent.l);
      primMap.delete(id);
    }
  }
  // rastros: una PolylineCollection (primitiva única) — miles de líneas
  if (now - (state._tr3dAt || 0) > 10000) {
    state._tr3dAt = now;
    rebuild3DTrails();
  }
  // cámaras → PointPrimitiveCollection
  for (const f of state.cameras.values()) {
    const p = f.properties;
    let e = primCams.get(p.id);
    if (!e) {
      e = primP.add({
        id: "cam:" + p.id,
        position: Cesium.Cartesian3.fromDegrees(p.lon, p.lat, 0),
        pixelSize: 4, color: Cesium.Color.RED.withAlpha(0.85),
        outlineColor: Cesium.Color.BLACK, outlineWidth: 1,
      });
      primCams.set(p.id, e);
    }
    e.show = visible.camera;
  }
  state.viewer.scene.requestRender();
}

export { init3D, render3D, move3D, showInfoPanel, hideInfoPanel, loadRoute };
