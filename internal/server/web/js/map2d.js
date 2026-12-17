// map2d.js — MapLibre + overlay deck.gl interleaved (tracks en el GL del mapa).
import { state, visible, passesFilter, EMPTY_FC, KIND_COLOR } from "./state.js";
import { displayPos } from "./motion.js";
import { hexA, toast, havKm, esc } from "./util.js";
import { buildAcIcons, iconCanvas3D, buildAtlas, getAtlas, iconKey, iconSize } from "./icons.js";
import { trackPopupHTML, cameraPopupHTML, meteoPopupHTML, enrichPopup, enrichWeather, airportLink } from "./popup.js";
import { sampleMeteo } from "./meteo.js";
import { loadRoute } from "./view3d.js";

/* ---------- estilo del basemap ---------- */

function basemapStyle() {
  if (state.cfg.mapStyleUrl) return state.cfg.mapStyleUrl;
  const raster = (tiles, attribution) => ({
    version: 8,
    // servidor de glifos gratuito (requerido para capas symbol con text-field)
    glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
    sources: { base: { type: "raster", tiles: [tiles], tileSize: 256, attribution } },
    layers: [
      // fondo negro navy JARVIS — cubre océano/zoom0/gaps de tiles
      { id: "bg", type: "background", paint: { "background-color": "#020813" } },
      { id: "base", type: "raster", source: "base", paint: {
        // atenúa el tile hacia la paleta JARVIS (cian sobre negro profundo)
        "raster-brightness-max": 0.72,
        "raster-saturation": -0.55,
        "raster-contrast": 0.12,
      } },
    ],
  });
  if (state.cfg.mapboxToken) {
    return raster(
      `https://api.mapbox.com/styles/v1/mapbox/dark-v11/tiles/256/{z}/{x}/{y}@2x?access_token=${state.cfg.mapboxToken}`,
      "© Mapbox");
  }
  // CARTO basemaps ya exige API key (devuelve tiles "API KEY REQUIRED").
  // Fallback keyless: Esri World Dark Gray — mismo estilo oscuro, CORS ok.
  return raster(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    "© Esri © OSM");
}

function init2D() {
  state.map = new maplibregl.Map({
    container: "map2d",
    style: basemapStyle(),
    center: [-80.2, 25.8],
    zoom: 6,
    attributionControl: { compact: true },
  });
  state.map.addControl(new maplibregl.NavigationControl(), "bottom-right");

  state.map.on("load", () => {
    // sin await: las siluetas SVG se rasterizan en paralelo; el canvas dibuja
    // el plano fallback hasta que lleguen (modelo propio = no hay addImage).
    buildAcIcons();
    try {
    state.map.addSource("cameras", { type: "geojson", data: EMPTY_FC });
    state.map.addSource("airports", { type: "geojson", data: EMPTY_FC });
    state.map.addSource("trails", { type: "geojson", data: EMPTY_FC });
    state.map.addSource("history", { type: "geojson", data: EMPTY_FC });
    state.map.addSource("route-endpoints", { type: "geojson", data: EMPTY_FC });

    // rastros recientes (ámbar aeronaves / azul barcos — estilo FR24).
    // Barcos visibles a todo zoom (mueven lento → derrota clara);
    // aeronaves solo >=3.5 (a zoom mundial sus rastros se apilan).
    state.map.addLayer({
      id: "trails-sea", type: "line", source: "trails",
      filter: ["==", ["get", "kind"], "vessel"],
      minzoom: 3,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#4fc3f7",
        "line-width": 1.8,
        "line-opacity": 0.5,
      },
    });
    state.map.addLayer({
      id: "trails-air", type: "line", source: "trails",
      filter: ["==", ["get", "kind"], "aircraft"],
      minzoom: 3.5,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": KIND_COLOR.aircraft,
        "line-width": 1.8,
        "line-opacity": 0.45,
      },
    });

    state.map.addLayer({
      id: "history-line", type: "line", source: "history",
      paint: { "line-color": "#00e0ff", "line-width": 2, "line-opacity": 0.8 },
    });

    // punto de origen del vuelo seleccionado (primer punto del histórico)
    state.map.addLayer({
      id: "route-origin", type: "circle", source: "route-endpoints",
      paint: {
        "circle-radius": 5,
        "circle-color": "#4dd06a",
        "circle-stroke-color": "#020813",
        "circle-stroke-width": 1.5,
      },
    });
    state.map.addLayer({
      id: "route-origin-label", type: "symbol", source: "route-endpoints",
      layout: {
        "text-field": ["get", "txt"],
        "text-font": ["Open Sans Semibold"],
        "text-size": 11,
        "text-offset": [0, -1.4],
      },
      paint: {
        "text-color": "#4dd06a",
        "text-halo-color": "#000",
        "text-halo-width": 1.2,
      },
    });

    // (Los tracks NO son capas GeoJSON: los renderiza deck.gl dentro del
    // GL de MapLibre — ver renderDeck. MapLibre solo mantiene
    // trails/history/cámaras.)

    state.map.addLayer({
      id: "cameras", type: "circle", source: "cameras",
      paint: {
        "circle-radius": 4, "circle-color": "#e04040",
        "circle-opacity": 0.8, "circle-stroke-width": 1, "circle-stroke-color": "#3d0a0a",
      },
    });

    // aeropuertos (dataset estático): puntos a zoom≥3 + etiqueta IATA a zoom≥5
    state.map.addLayer({
      id: "airports", type: "circle", source: "airports", minzoom: 3,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2.5, 8, 4],
        "circle-color": "#ffd27f", "circle-opacity": 0.85,
        "circle-stroke-width": 1, "circle-stroke-color": "#5a4517",
      },
    });
    state.map.addLayer({
      id: "airport-labels", type: "symbol", source: "airports", minzoom: 5,
      layout: {
        "text-field": ["get", "iata"], "text-size": 10,
        "text-offset": [0, 1.1], "text-anchor": "top",
        "text-font": ["Noto Sans Regular"],
      },
      paint: { "text-color": "#ffd27f", "text-halo-color": "#000", "text-halo-width": 1.2 },
    });
    fetch("/api/airports").then(r => r.json()).then(fc => {
      state.airports = fc;
      if (state.map.getSource("airports")) state.map.getSource("airports").setData(fc);
    }).catch(() => {});
    state.map.on("click", "airports", e => {
      const p = e.features[0].properties;
      const popup = new maplibregl.Popup({ maxWidth: "320px" })
        .setLngLat(e.lngLat)
        .setHTML(`<div class="popup-title">✈ ${esc(p.name)}</div>` +
          `<div class="pp-grid">` +
          `<div class="pp-kv"><span>iata</span><b>${esc(p.iata)}</b></div>` +
          `<div class="pp-kv"><span>icao</span><b>${esc(p.icao)}</b></div>` +
          `<div class="pp-kv"><span>ciudad</span><b>${esc(p.city)}</b></div>` +
          `<div class="pp-kv"><span>país</span><b>${esc(p.country)}</b></div>` +
          `</div><div class="popup-meta"><a href="https://www.flightradar24.com/airport/${encodeURIComponent(p.iata.toLowerCase())}" target="_blank" rel="noopener">flightradar24 ↗</a></div>`)
        .addTo(state.map);
      enrichWeather(popup.getElement(), e.lngLat.lat, e.lngLat.lng);
    });

    state.map.on("click", "cameras", e => {
      const p = e.features[0].properties;
      const popup = new maplibregl.Popup({ maxWidth: "320px" })
        .setLngLat(e.lngLat)
        .setHTML(cameraPopupHTML(p))
        .addTo(state.map);
      enrichWeather(popup.getElement(), e.lngLat.lat, e.lngLat.lng);
    });

    // hit-test manual sobre el canvas overlay (los tracks ya no son capas)
    state.map.on("click", e => {
      const hit = nearestTrack(e.point);
      if (!hit) {
        // campo METEO activo → muestra interpolada en CUALQUIER punto
        if (visible.meteo && state.meteo.pts.length) {
          const mp = sampleMeteo(e.lngLat.lng, e.lngLat.lat);
          if (mp) {
            new maplibregl.Popup({ maxWidth: "300px" })
              .setLngLat(e.lngLat)
              .setHTML(meteoPopupHTML(mp))
              .addTo(state.map);
            return;
          }
        }
        // clic en vacío → suelta la mira y cierra la ficha
        state.selectedTrack = null;
        if (state.selCard && state.selCard.popup) { state.selCard.popup.remove(); state.selCard = null; }
        return;
      }
      const p = hit.properties;
      // cierra ficha anterior — los popups no se reemplazan solos y se apilaban
      if (state.selCard && state.selCard.popup) state.selCard.popup.remove();
      state.selectedTrack = p.id;
      originCoord = null; originCode = "";
      if (state.map.getSource("route-endpoints")) state.map.getSource("route-endpoints").setData(EMPTY_FC);
      const popup = new maplibregl.Popup({ maxWidth: "320px" })
        .setLngLat(displayPos(p))   // anclado al track, no al punto del clic
        .setHTML(trackPopupHTML(p))
        .addTo(state.map);
      // ficha viva: el popup persigue al objeto y refresca sus datos
      const cardEl = popup.getElement().querySelector(".maplibregl-popup-content");
      state.selCard = { popup, el: cardEl, id: p.id };
      popup.on("close", () => {
        if (state.selCard && state.selCard.popup === popup) state.selCard = null;
        if (state.selectedTrack === p.id) state.selectedTrack = null; // suelta la mira
      });
      enrichPopup(cardEl, p, hit.geometry.coordinates);
      loadHistory(p.id);
      loadRoute(p.id, async rt => {
        const el = popup.getElement().querySelector(".maplibregl-popup-content");
        const [o, d] = await Promise.all([
          rt.origin ? airportLink(rt.origin) : "?",
          rt.destination ? airportLink(rt.destination) : "?",
        ]);
        if (el) el.insertAdjacentHTML("beforeend",
          `<div class="ib-row">ruta: ${o} → ${d}</div>`);
        if (rt.origin) {
          originCode = `✈ ${rt.origin}`;
          if (originCoord) setOriginMarker(originCoord, originCode);
        }
      });
    });
    // cursor pointer sobre entidades (throttle 150ms)
    let _hoverAt = 0;
    state.map.on("mousemove", e => {
      const now = Date.now();
      if (now - _hoverAt < 150) return;
      _hoverAt = now;
      state.map.getCanvas().style.cursor = nearestTrack(e.point) ? "pointer" : "";
    });

    // materializa los iconos no-aéreos antes de construir el atlas
    for (const [k, v] of [["vessel", 0], ["vessel", 1], ["satellite", 0],
      ["event", 0], ["volcano", 0], ["news", 0], ["quake", 0],
      ["threat", 0], ["threat", 1], ["threat", 2], ["attack", 0]])
      iconCanvas3D(k, v);
    } catch (e) { console.error("[map2d] init layers", e); }
    // siempre: el overlay de tracks y mapReady no dependen de las capas
    initDeckOverlay();
    state.mapReady = true;
  });
}

let originCoord = null, originCode = "";

async function loadHistory(id) {
  try {
    const feat = await fetch(`/api/tracks/${encodeURIComponent(id)}/history?limit=300`).then(r => r.json());
    if (state.mapReady && state.map.getSource("history")) {
      state.map.getSource("history").setData(feat);
      const c = feat?.geometry?.coordinates;
      if (c && c.length) {
        originCoord = c[0].slice(0, 2);
        setOriginMarker(originCoord, originCode || "origen");
      }
    }
  } catch { /* sin histórico */ }
}

function setOriginMarker(coord, txt) {
  if (!state.mapReady || !state.map.getSource("route-endpoints")) return;
  state.map.getSource("route-endpoints").setData({
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      geometry: { type: "Point", coordinates: coord },
      properties: { txt },
    }],
  });
}

/* ── Render de tracks con deck.gl MapboxOverlay ──────────────────────
   Interleaved: deck.gl renderiza dentro del contexto GL de MapLibre en
   el mismo frame → sincronización perfecta con el basemap (pan/zoom/
   inercia), imposible que "flote". GPU instancing → 60k+ entidades a
   60fps con dead reckoning. Picking nativo reemplaza el hit-test manual. */

let overlay = null;

function initDeckOverlay() {
  buildAtlas();
  overlay = new deck.MapboxOverlay({ interleaved: true, layers: [] });
  state.map.addControl(overlay);
  // rAF continuo: deck re-evalúa getPosition (dead reckoning) cada frame
  // y repinta solo si algo cambió — sin listeners de eventos del mapa.
  const loop = () => {
    requestAnimationFrame(loop);
    if (state.is3d || !state.mapReady) return;
    try { renderDeck(); } catch (e) { console.error("deck render", e); }
  };
  requestAnimationFrame(loop);
  console.log("[deck] overlay iniciado — tracks=%d", state.tracks.size);
}

// hex "#rrggbb" → [r,g,b,a]

function renderDeck() {
  buildAtlas(); // por si llegaron variantes nuevas
  const { atlas: _atlas, mapping: _iconMap } = getAtlas();
  const nowMs = Date.now();
  const z = state.map.getZoom(), showSea = z >= 3, showLbl = z >= 4.5;
  const b = state.map.getBounds().toArray();
  const padLon = (b[1][0] - b[0][0]) * 0.05 + 0.3, padLat = (b[1][1] - b[0][1]) * 0.05 + 0.3;
  const inView = p => {
    const lon = p._lon ?? p.lon, lat = p._lat ?? p.lat;
    return !(lon < b[0][0] - padLon || lon > b[1][0] + padLon ||
             lat < b[0][1] - padLat || lat > b[1][1] + padLat);
  };

  const icons = [], labels = [], quakes = [], attacks = [], arcs = [];
  for (const f of state.tracks.values()) {
    const p = f.properties;
    if (!passesFilter(p)) continue;
    if (p.kind === "vessel" && !showSea) continue;
    if (!inView(p)) continue;
    switch (p.kind) {
      case "quake":   quakes.push(p); break;
      case "attack":
        icons.push(p);
        if (p.dstLat && p.dstLon) arcs.push(p);
        break;
      default:        icons.push(p); break;
    }
    if (showLbl && p.label) labels.push(p);
  }

  overlay.setProps({ layers: [
    // ── capa METEO (premium): campos interpolados, DEBAJO de los tracks ──
    // campo MUNDIAL grosero (cubre el globo sin interactuar) + LOCAL fino
    // sobre el viewport; bitmaps bilineales, nunca iconos aislados.
    // deck revienta con image undefined → capa solo existe si hay canvas.
    ...(state.meteo.world?.field ? [new deck.BitmapLayer({
      id: "meteo-world",
      visible: visible.meteo,
      image: state.meteo.world.field,
      bounds: state.meteo.world.bbox,
      opacity: 1, pickable: false,
      updateTriggers: { image: state.meteo.at },
    })] : []),
    ...(state.meteo.world?.seaField ? [new deck.BitmapLayer({
      id: "meteo-world-sea",
      visible: visible.meteo,
      image: state.meteo.world.seaField,
      bounds: state.meteo.world.bbox,
      opacity: 1, pickable: false,
      updateTriggers: { image: state.meteo.at },
    })] : []),
    ...(state.meteo.local?.field ? [new deck.BitmapLayer({
      id: "meteo-field",
      visible: visible.meteo,
      image: state.meteo.local.field,
      bounds: state.meteo.local.bbox,
      opacity: 1, pickable: false,
      updateTriggers: { image: state.meteo.at },
    })] : []),
    ...(state.meteo.local?.seaField ? [new deck.BitmapLayer({
      id: "meteo-sea-field",
      visible: visible.meteo,
      image: state.meteo.local.seaField,
      bounds: state.meteo.local.bbox,
      opacity: 1, pickable: false,
      updateTriggers: { image: state.meteo.at },
    })] : []),
    // flechas de dirección — solo a zoom alto sobre la grilla local
    new deck.IconLayer({
      id: "meteo-wind",
      data: visible.meteo && z >= 5 && state.meteo.local ? state.meteo.local.pts : [],
      iconAtlas: getMeteoAtlas().url,
      iconMapping: getMeteoAtlas().mapping,
      getIcon: () => "arrow",
      getPosition: q => [q.lon, q.lat],
      getSize: 15, sizeUnits: "pixels",
      // wdir meteo = "de dónde viene"; la flecha dibuja hacia dónde va (+180°)
      getAngle: q => -(q.wdir + 180),
      getColor: q => [...windColor(q.wspd).slice(0, 3), 200],
      billboard: true,
      pickable: false,
      updateTriggers: { all: state.meteo.at },
    }),
    // arcos de ataque: origen hostil → nuestra IP pública
    new deck.ArcLayer({
      id: "arcs", data: arcs,
      getSourcePosition: p => [p._lon ?? p.lon, p._lat ?? p.lat],
      getTargetPosition: p => [p.dstLon, p.dstLat],
      getSourceColor: [255, 34, 68, 230],
      getTargetColor: [255, 34, 68, 40],
      getWidth: 2, widthUnits: "pixels",
      pickable: true,
    }),
    // sismos: círculo ∝ magnitud + banda oficial
    new deck.ScatterplotLayer({
      id: "quakes", data: quakes,
      getPosition: p => [p._lon, p._lat],
      getRadius: p => (p.magR || 5),
      radiusUnits: "pixels",
      getFillColor: p => hexA(p.magColor || "#ef4444", 216),
      getLineColor: p => p.tsunami ? hexA("#00e5ff", 255) : [0, 0, 0, 255],
      lineWidthMinPixels: 1.2, stroked: true,
      pickable: true,
    }),
    // iconos GPU: aviones/barcos/sats/eventos/amenazas/ataques
    new deck.IconLayer({
      id: "icons", data: icons,
      iconAtlas: _atlas,
      iconMapping: _iconMap,
      getIcon: iconKey,
      getPosition: p => displayPos(p),
      getSize: iconSize,
      sizeUnits: "pixels",
      // heading es horario desde el norte → deck rota CCW → signo negativo
      getAngle: p => { displayPos(p); return -(p._hdg || 0); },
      billboard: true,
      pickable: true,
      // dead reckoning: re-evalúa posición cada frame aunque el dato no cambie
      updateTriggers: { getPosition: nowMs },
    }),
    // mira de selección: anillo pulsante que sigue al track (estilo GEV)
    new deck.ScatterplotLayer({
      id: "selring",
      data: (state.selectedTrack && state.tracks.get(state.selectedTrack))
        ? [state.tracks.get(state.selectedTrack).properties] : [],
      getPosition: p => displayPos(p),
      // pulso 12→18px: la "mira" marca el objetivo y respira
      getRadius: () => 15 + 4 * Math.sin(nowMs / 260),
      radiusUnits: "pixels",
      filled: false, stroked: true,
      getLineColor: hexA("#00e5ff", 230),
      lineWidthMinPixels: 2,
      pickable: false,
      updateTriggers: { getPosition: nowMs, getRadius: nowMs },
    }),
    // etiquetas solo con zoom alto — labels de 60k items saturan.
    // CollisionFilter = el "arbiter" de GEV: oculta los que se solapan.
    new deck.TextLayer({
      id: "labels", data: labels,
      getPosition: p => displayPos(p),
      getText: p => p.label,
      getSize: 10, sizeUnits: "pixels",
      getPixelOffset: [11, -5],
      getTextAnchor: "start", getAlignmentBaseline: "top",
      fontFamily: "Segoe UI, sans-serif",
      fontSettings: { sdf: true }, // requerido para outline (silencia el warning)
      // atlas default = ASCII puro; labels con tildes/ñ (Puerto, Coquimbo)
      // renderizaban "Missing character" → "auto" deriva el charset del data
      characterSet: "auto",
      outlineWidth: 2, outlineColor: [10, 14, 20, 230],
      getColor: p => p.kind === "vessel" ? hexA("#9fd4ff", 255) : hexA("#ffe9b0", 255),
      pickable: true,
      updateTriggers: { getPosition: nowMs },
      extensions: [new deck.CollisionFilterExtension()],
      collisionGroup: "trk",
      // prioridad: emerg/militar > aéreo > resto — labels importantes ganan
      getCollisionPriority: p =>
        p.emerg ? 3 : (p.military || p.naval) ? 2 : p.kind === "aircraft" ? 1 : 0,
    }),
  ]});
}

// hit-test con picking GPU de deck.gl (más preciso que la distancia manual)

function nearestTrack(point) {
  if (!state.map || !overlay) return null;
  const info = overlay.pickObject({ x: point.x, y: point.y, radius: 12 });
  if (!info || !info.object) return null;
  const p = info.object;
  return state.tracks.get(p.id) || { properties: p };
}

/* ---------- capa METEO: atlas propio (flecha máscara, teñida por getColor) */

let meteoAtlas = null;
function getMeteoAtlas() {
  if (meteoAtlas) return meteoAtlas;
  const cv = document.createElement("canvas");
  cv.width = cv.height = 32;
  const c = cv.getContext("2d");
  c.strokeStyle = c.fillStyle = "#fff"; c.lineWidth = 3; c.lineCap = "round";
  c.beginPath(); c.moveTo(16, 28); c.lineTo(16, 7); c.stroke();         // astil
  c.beginPath(); c.moveTo(8, 16); c.lineTo(16, 3); c.lineTo(24, 16); c.fill(); // punta ↑ (norte)
  meteoAtlas = {
    url: cv.toDataURL(),
    mapping: { arrow: { x: 0, y: 0, width: 32, height: 32, mask: true } },
  };
  return meteoAtlas;
}

// escala tipo Beaufort: calm→huracán, de cian a rojo
function windColor(kn) {
  return kn < 8 ? [127, 216, 255, 220] : kn < 16 ? [0, 229, 255, 235]
    : kn < 25 ? [255, 213, 74, 240] : kn < 33 ? [255, 154, 60, 245]
    : [255, 77, 77, 250];
}

function render2D() {
  if (!state.mapReady) return;
  const now = Date.now();
  if (state.dirtyC) {
    const camFeats = visible.camera ? [...state.cameras.values()] : [];
    state.map.getSource("cameras").setData({ type: "FeatureCollection", features: camFeats });
    state.dirtyC = false;
  }
  // visibilidad de capas estáticas (aeropuertos) según el panel
  for (const id of ["airports", "airport-labels"]) {
    if (state.map.getLayer(id)) {
      state.map.setLayoutProperty(id, "visibility", visible.airport ? "visible" : "none");
    }
  }
  // trails: máx 1 rebuild cada 5s (es el source más pesado)
  if (state.dirtyTr && now - state._trAt > 5000) {
    state.dirtyTr = false;
    state._trAt = now;
    const tFeats = [];
    const seaZ = state.map.getZoom() >= 3;
    for (const [id, segs] of state.trails) {
      const trk = state.tracks.get(id);
      if (!segs.length || !trk || !passesFilter(trk.properties)) continue;
      if (trk.properties.kind === "vessel" && !seaZ) continue; // LOD igual que tracks
      const p = trk.properties;
      // el trail termina en la posición PREDICHA: la punta toca el icono,
      // si no el avión aparece "adelantado" respecto a su línea.
      const lines = segs.map(s => s.slice());
      if (p.kind === "aircraft" || p.kind === "vessel" || p.kind === "satellite") {
        const [plon, plat] = displayPos(p);
        lines[lines.length - 1].push([plon, plat, p.alt_m || 0]);
      }
      tFeats.push({
        type: "Feature",
        geometry: { type: "MultiLineString", coordinates: lines },
        properties: { id, kind: p.kind },
      });
    }
    state.map.getSource("trails").setData({ type: "FeatureCollection", features: tFeats });
  }
}

export { init2D, render2D, loadHistory };
