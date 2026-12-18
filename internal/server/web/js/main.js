// main.js — orquestador del frontend Ojo de Dios.
import { state, TRAIL_REFRESH_MS } from "./state.js";
import { initUI, updateStats, updateFeeds } from "./ui.js";
import { init2D, render2D } from "./map2d.js";
import { render3D, move3D, init3D } from "./view3d.js";
import { connect, refreshTrails } from "./net.js";
import { initReplay } from "./replay.js";
import { initMeteo } from "./meteo.js";
import { initRadar } from "./radar.js";
import { initAnalytics } from "./analytics.js";
import { tickSelCard } from "./popup.js";

async function main() {
  state.cfg = await fetch("/api/config").then(r => r.json()).catch(() => ({}));
  initUI();
  initReplay();
  initAnalytics();
  init2D();
  initMeteo(); // listeners sobre state.map → después de init2D
  initRadar();
  // pre-calienta Cesium oculto (visibility:hidden conserva tamaño) → los
  // tiles del globo llegan antes de que el usuario pulse 3D
  setTimeout(() => {
    const c3 = document.getElementById("cesium3d");
    if (!state.is3d && !state.viewer && c3 && typeof Cesium !== "undefined") {
      c3.classList.replace("hidden", "warm");
      init3D().catch(e => console.error("cesium warmup", e));
    }
  }, 2500);
  connect();
  refreshTrails();
  setInterval(refreshTrails, TRAIL_REFRESH_MS); // rastros live desde la tabla
  setInterval(() => { render2D(); if (state.is3d) render3D(); tickSelCard(); }, 1000);
  setInterval(move3D, 1500); // posición viva sin rebuild (primitivas ya creadas)
  setInterval(updateStats, 4000);
  updateFeeds();
  setInterval(updateFeeds, 20000); // frescura de feeds (honesta, no decorativa)
  // auto-refresco de snapshots de cámaras abiertas (cada 15s)
  setInterval(() => {
    document.querySelectorAll("img[data-camimg]").forEach(img => {
      const base = img.dataset.camimg;
      img.src = base + (base.includes("?") ? "&" : "?") + "_t=" + Date.now();
    });
  }, 15000);
}

main();
