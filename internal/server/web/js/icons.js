// icons.js — sprites canvas + atlas para deck.gl + clasificación ICAO.
import { KIND_COLOR } from "./state.js";

/* ---------- mapa 2D ---------- */

// Silueta de avión (vista cenital, morro hacia arriba = rumbo 0°) dibujada
// en canvas — sin depender de fuentes, sprites ni servidores de glifos.

function makePlaneCanvas(color) {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.beginPath();
  // morro + fuselaje
  ctx.moveTo(24, 2);
  ctx.quadraticCurveTo(27, 6, 27, 12);
  ctx.lineTo(27, 17);
  // ala derecha (flecha hacia atrás)
  ctx.lineTo(46, 31);
  ctx.lineTo(46, 34);
  ctx.lineTo(27, 26);
  ctx.lineTo(27, 36);
  // estabilizador derecho
  ctx.lineTo(38, 44);
  ctx.lineTo(38, 46.5);
  ctx.lineTo(26, 42.5);
  // deriva vertical
  ctx.lineTo(25.5, 47);
  ctx.lineTo(22.5, 47);
  ctx.lineTo(22, 42.5);
  // estabilizador izquierdo
  ctx.lineTo(10, 46.5);
  ctx.lineTo(10, 44);
  ctx.lineTo(21, 36);
  ctx.lineTo(21, 26);
  // ala izquierda
  ctx.lineTo(2, 34);
  ctx.lineTo(2, 31);
  ctx.lineTo(21, 17);
  ctx.lineTo(21, 12);
  ctx.quadraticCurveTo(21, 6, 24, 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  return c;
}

// Silueta de buque (vista cenital, proa arriba = rumbo 0°).

function makeShipCanvas(color) {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  // casco: proa puntiaguda, costados rectos, popa redondeada
  ctx.beginPath();
  ctx.moveTo(24, 2);
  ctx.bezierCurveTo(30, 9, 34, 15, 34, 23);
  ctx.lineTo(34, 32);
  ctx.quadraticCurveTo(34, 43, 24, 45);
  ctx.quadraticCurveTo(14, 43, 14, 32);
  ctx.lineTo(14, 23);
  ctx.bezierCurveTo(14, 15, 18, 9, 24, 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // puente/superestructura junto a popa
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.fillRect(19, 30, 10, 9);
  ctx.strokeRect(19, 30, 10, 9);
  return c;
}

// Triángulo de advertencia para eventos (incidentes de tráfico, alertas).

function makeWarnCanvas() {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = KIND_COLOR.event;
  ctx.strokeStyle = "rgba(0,0,0,0.8)";
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(24, 4);
  ctx.lineTo(46, 42);
  ctx.lineTo(2, 42);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#1a1005";
  ctx.font = "bold 26px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("!", 24, 30);
  return c;
}

// Glyphs de eventos globales: sismo (onda sísmica), volcán (cono+humo),
// noticia (diamante OSINT), satélite (paneles solares + cuerpo).

function makeSatelliteCanvas() {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = KIND_COLOR.satellite;
  ctx.strokeStyle = "rgba(0,0,0,0.8)";
  ctx.lineWidth = 2;
  // paneles solares (rect alargados a ambos lados)
  ctx.fillRect(2, 20, 12, 9);
  ctx.fillRect(34, 20, 12, 9);
  ctx.strokeRect(2, 20, 12, 9);
  ctx.strokeRect(34, 20, 12, 9);
  // bus central
  ctx.fillRect(20, 15, 8, 19);
  ctx.strokeRect(20, 15, 8, 19);
  // antena
  ctx.beginPath(); ctx.moveTo(24, 34); ctx.lineTo(24, 40);
  ctx.stroke();
  ctx.beginPath(); ctx.arc(24, 42.5, 2.6, 0, Math.PI * 2); ctx.fill();
  return c;
}

function makeQuakeCanvas() {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.strokeStyle = KIND_COLOR.quake;
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(3, 24); ctx.lineTo(11, 24); ctx.lineTo(15, 8);
  ctx.lineTo(23, 40); ctx.lineTo(27, 12); ctx.lineTo(31, 28);
  ctx.lineTo(35, 24); ctx.lineTo(45, 24);
  ctx.stroke();
  return c;
}

function makeVolcanoCanvas() {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = KIND_COLOR.volcano;
  ctx.strokeStyle = "rgba(0,0,0,0.8)";
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(18, 18); ctx.lineTo(30, 18); ctx.lineTo(44, 44);
  ctx.lineTo(4, 44); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = "rgba(0,0,0,0.85)";
  ctx.fillRect(18, 14, 12, 5);
  ctx.fillStyle = KIND_COLOR.volcano;
  ctx.globalAlpha = 0.9;
  for (const [x, y, r] of [[20, 8, 3], [27, 4, 3.6], [33, 9, 2.6]]) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  return c;
}

function makeNewsCanvas() {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = KIND_COLOR.news;
  ctx.strokeStyle = "rgba(0,0,0,0.8)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(24, 6); ctx.lineTo(40, 24); ctx.lineTo(24, 42);
  ctx.lineTo(8, 24); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = "#06231f";
  ctx.beginPath(); ctx.arc(24, 24, 5, 0, Math.PI * 2); ctx.fill();
  return c;
}

// Rombo de threat intel: c2 (rojo fuerte) / malware_host / scanner (tenue).

function makeThreatCanvas(variant) {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = variant === 2 ? "#ff5c33" : variant === 1 ? "#ff3b5c" : "rgba(255,59,92,0.55)";
  ctx.strokeStyle = "rgba(0,0,0,0.85)";
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(24, 4); ctx.lineTo(44, 24); ctx.lineTo(24, 44); ctx.lineTo(4, 24);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  // crosshair interno
  ctx.strokeStyle = "rgba(20,0,5,0.9)"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(24, 24, 8, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(24, 14); ctx.lineTo(24, 34);
  ctx.moveTo(14, 24); ctx.lineTo(34, 24); ctx.stroke();
  return c;
}

// Punto de origen de ataque: punto rojo + anillo (el arco se dibuja aparte).

function makeAttackCanvas() {
  const s = 48;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d");
  ctx.fillStyle = KIND_COLOR.attack;
  ctx.strokeStyle = "rgba(0,0,0,0.85)";
  ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.arc(24, 24, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = KIND_COLOR.attack; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(24, 24, 17, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.beginPath(); ctx.arc(24, 24, 3, 0, Math.PI * 2); ctx.fill();
  return c;
}

/* ── Siluetas de aeronave clasificadas por tipo ICAO ──
   Portadas de osint-eye/icons.js (que a su vez las portó de
   gods-eye-view/src/data/aircraftIcons.js — set de reconocimiento MIT).
   Cada clase se renderiza en las 5 variantes de color del mapa:
   amber (crucero civil) · red (militar) · green (<2000m) · gray (tierra)
   · emerg (squawk de emergencia). */

const AC_BODIES = {
  airliner:
    '<path d="M0,-42 C 3.8,-40 4.6,-34 4.6,-26 L 4.6,-14 L 32,4 L 34,6 L 34,10 L 31.4,9.2 L 4.6,2.4 L 4.2,20 L 14,28 L 14,32 L 0,28.6 L -14,32 L -14,28 L -4.2,20 L -4.6,2.4 L -31.4,9.2 L -34,10 L -34,6 L -32,4 L -4.6,-14 L -4.6,-26 C -4.6,-34 -3.8,-40 0,-42 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<path d="M-15.5,-1.5 l3,7.6 4,-1.4 -1.5,-8.4 Z" fill="white"/>' +
    '<path d="M15.5,-1.5 l-3,7.6 -4,-1.4 1.5,-8.4 Z" fill="white"/>' +
    '<path d="M-1.6,33.5 L 1.6,33.5 L 1.6,40 L -1.6,40 Z" fill="white"/>',
  widebody:
    '<path d="M0,-45 C 5.6,-43 6.8,-36 6.8,-27 L 6.8,-12 L 38,9 L 41.5,12.4 L 41.5,16.6 L 37.6,15 L 6.8,6 L 6.3,21 L 17,30 L 17,34.6 L 0,30.4 L -17,34.6 L -17,30 L -6.3,21 L -6.8,6 L -37.6,15 L -41.5,16.6 L -41.5,12.4 L -38,9 L -6.8,-12 L -6.8,-27 C -6.8,-36 -5.6,-43 0,-45 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<path d="M-19,2 l3.6,9 4.8,-1.7 -1.8,-10 Z" fill="white"/>' +
    '<path d="M19,2 l-3.6,9 -4.8,-1.7 1.8,-10 Z" fill="white"/>' +
    '<path d="M-2,35.5 L 2,35.5 L 2,42.5 L -2,42.5 Z" fill="white"/>',
  quadjet:
    '<path d="M0,-45 C 7,-42 9,-34 9,-25 L 9,-11 L 46,12 L 46,21 L 9,11.5 L 8.4,21 L 20,31 L 20,37.5 L 0,32 L -20,37.5 L -20,31 L -8.4,21 L -9,11.5 L -46,21 L -46,12 L -9,-11 L -9,-25 C -9,-34 -7,-42 0,-45 Z" fill="white" stroke="rgba(0,0,0,0.38)" stroke-width="2" stroke-linejoin="round"/>' +
    '<rect x="-31" y="9" width="7" height="12" rx="2" fill="white"/>' +
    '<rect x="-17" y="4.5" width="7" height="12" rx="2" fill="white"/>' +
    '<rect x="10" y="4.5" width="7" height="12" rx="2" fill="white"/>' +
    '<rect x="24" y="9" width="7" height="12" rx="2" fill="white"/>',
  turboprop:
    '<path d="M0,-40 C 3.4,-38.5 4.2,-33 4.2,-26 L 4.2,-18 L 36,-15.5 L 36,-7.5 L 4.2,-8 L 3.8,22 L 13,27.5 L 13,31.5 L 0,28.6 L -13,31.5 L -13,27.5 L -3.8,22 L -4.2,-8 L -36,-7.5 L -36,-15.5 L -4.2,-18 L -4.2,-26 C -4.2,-33 -3.4,-38.5 0,-40 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<circle cx="-17.5" cy="-16.5" r="7.5" fill="white" fill-opacity="0.5"/>' +
    '<circle cx="17.5" cy="-16.5" r="7.5" fill="white" fill-opacity="0.5"/>' +
    '<path d="M-19.5,-19 h4 v5 h-4 Z" fill="white"/>' +
    '<path d="M15.5,-19 h4 v5 h-4 Z" fill="white"/>' +
    '<path d="M-1.7,31.5 L 1.7,31.5 L 1.7,38.5 L -1.7,38.5 Z" fill="white"/>',
  light:
    '<path d="M0,-27 C 4,-25 5.2,-20 5.2,-13 L 5.2,-9 L 27,-9 L 27,6 L 5.2,6 L 5.2,16 L 11.5,23 L 11.5,27 L 0,23.5 L -11.5,27 L -11.5,23 L -5.2,16 L -5.2,6 L -27,6 L -27,-9 L -5.2,-9 L -5.2,-13 C -5.2,-20 -4,-25 0,-27 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<ellipse cx="0" cy="-29" rx="12" ry="3.8" fill="white" fill-opacity="0.5"/>',
  glider:
    '<path d="M0,-35 C 2.4,-33 3,-29 3,-25 L 3,-14 L 45,-10.5 L 45,-3.5 L 2.9,-6 L 2.2,32 L -2.2,32 L -2.9,-6 L -45,-3.5 L -45,-10.5 L -3,-14 L -3,-25 C -3,-29 -2.4,-33 0,-35 Z" fill="white" stroke="rgba(0,0,0,0.38)" stroke-width="2" stroke-linejoin="round"/>' +
    '<rect x="-10.5" y="32.5" width="21" height="5" rx="1.5" fill="white" stroke="rgba(0,0,0,0.38)" stroke-width="2"/>',
  helicopter:
    '<circle cx="0" cy="-6" r="31" fill="white" fill-opacity="0.22"/>' +
    '<g transform="rotate(45 0 -6)"><rect x="-30.5" y="-8.2" width="61" height="4.4" rx="2.2" fill="white" fill-opacity="0.9"/><rect x="-30.5" y="-8.2" width="61" height="4.4" rx="2.2" fill="white" fill-opacity="0.9" transform="rotate(90 0 -6)"/></g>' +
    '<path d="M0,-22 C 8,-20 10.5,-13 10.5,-6 C 10.5,2 7.5,7 0,8.5 C -7.5,7 -10.5,2 -10.5,-6 C -10.5,-13 -8,-20 0,-22 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4"/>' +
    '<path d="M-2.6,8 L 2.6,8 L 1.8,32 L -1.8,32 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4"/>' +
    '<path d="M-8,27 L 8,27 L 8,30.6 L -8,30.6 Z" fill="white"/>' +
    '<circle cx="5.6" cy="35" r="6" fill="white" fill-opacity="0.6"/>' +
    '<circle cx="5.6" cy="35" r="2.1" fill="white"/>',
  fastjet:
    '<path d="M0,-43 L 3.5,-30 C 4,-24 4.6,-16 5,-8 L 27,20 L 27,26 L 6,16 L 8,30 L 8,34 L 3,31 L 3,38 L 6.5,42 L 6.5,44 L 0,41.5 L -6.5,44 L -6.5,42 L -3,38 L -3,31 L -8,34 L -8,30 L -6,16 L -27,26 L -27,20 L -5,-8 C -4.6,-16 -4,-24 -3.5,-30 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4" stroke-linejoin="round"/>',
  bizjet:
    '<path d="M0,-42 L 2.6,-36 L 3.4,-26 L 3.4,-8 L 27,8 L 27,13 L 3.6,6 L 3.6,16 L 8,18 L 8,26 L 3.8,25 L 3.2,30 L 15,34 L 15,38 L 2.4,36 L 0,40 L -2.4,36 L -15,38 L -15,34 L -3.2,30 L -3.8,25 L -8,26 L -8,18 L -3.6,16 L -3.6,6 L -27,13 L -27,8 L -3.4,-8 L -3.4,-26 L -2.6,-36 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4" stroke-linejoin="round"/>',
  uav:
    '<path d="M0,-40 C 3.6,-40 4.6,-35 4.4,-30 L 2.4,-12 L 43,-7 L 43,-2.5 L 2.3,0 L 2.1,24 L 13,32 L 13,36 L 1.6,30 L 0,38 L -1.6,30 L -13,36 L -13,32 L -2.1,24 L -2.3,0 L -43,-2.5 L -43,-7 L -2.4,-12 L -4.4,-30 C -4.6,-35 -3.6,-40 0,-40 Z" fill="white" stroke="rgba(0,0,0,0.32)" stroke-width="1.4" stroke-linejoin="round"/>',
};

const AC_CLASSES = Object.keys(AC_BODIES);

const AC_VARIANTS = { amber: "#ffb020", red: "#ff4438", green: "#4dd06a", gray: "#9aa4ad", emerg: "#ff2dd0" };

// Clasificación ICAO → clase de silueta (tablas portadas de osint-eye).

const _HELI = new Set("EC20 EC25 EC30 EC35 EC45 EC55 AS50 AS55 AS65 AS32 A109 A119 A139 A169 A189 B06 B06T B407 B412 B427 B429 B430 B505 S76 S92 S61 S64 H60 H500 MD52 MD60 R22 R44 R66 EXEC EXPL GAZL LYNX NH90 PUMA SCAV UH1 B105 B212 B214 B222 AC H47 H64".split(" "));

const _QUAD = new Set("B741 B742 B743 B744 B748 B74S B74R B74D A388 A342 A343 A345 A346 A124 C5M A225 IL96 B52 A140".split(" "));

const _WIDE = new Set("A306 A30B A310 A332 A333 A338 A339 A359 A35K B762 B763 B764 B772 B77L B773 B77W B778 B779 B788 B789 B78X MD11 IL86 DC10 L101 A337 B767 B777 B787 C17 K35R".split(" "));

const _TPROP = new Set("DH8A DH8B DH8C DH8D AT43 AT44 AT45 AT46 AT72 AT73 AT75 AT76 SF34 SB20 SW3 SW4 E110 E120 C208 C212 C408 PC12 B190 BE20 B350 B300 JS31 JS32 JS41 D228 D328 F50 F27 ATP TBM7 TBM8 TBM9 TBM0 PC6 C441 C425 DHC6 DHC7 C130 C30J AN12 AN26 AN32 SH36 CVLT SAAB A400".split(" "));

const _GLIDER = new Set("DISC DUOD VENT NIMB NIM3 NIM4 JANS ARCE DG40 DG80 DG1T DG30 DG50 LS3 LS4 LS6 LS7 LS8 STD3 G103 G102 G104 PW5 PW6 L13 L23 L33 PIK PEGA KEST TWIN AS33 ASW ASG ASK VENS GLID MOSQ DIMO".split(" "));

const _LIGHT = new Set("C150 C152 C162 C172 C72R C175 C177 C180 C182 C185 C188 C206 C207 C210 C310 C337 SR20 SR22 S22T PA18 PA24 PA28 P28A P28B P28R PA32 P32R PA34 PA38 PA44 PA46 DA20 DA40 DA42 DA62 BE33 BE35 BE36 BE58 BE76 BE19 BE23 BE24 M20P M20T AA1 AA5 GLAS COL4 RV4 RV6 RV7 RV8 RV9 RV10 RV14 GA8 G115 BL8 CH7".split(" "));

const _BIZ = new Set("C500 C501 C510 C525 C25A C25B C25C C25M C550 C551 C560 C56X C650 C680 C68A C700 C750 CL30 CL35 CL60 GLF2 GLF3 GLF4 GLF5 GLF6 GA5C GA6C G150 G280 GL5T GL7T GLEX LJ23 LJ24 LJ25 LJ31 LJ35 LJ40 LJ45 LJ55 LJ60 LJ70 LJ75 FA10 FA20 FA50 FA7X FA8X F900 F2TH H25A H25B H25C HDJT E50P E55P E545 E550 PC24 PRM1 BE40 ASTR WW24 SF50".split(" "));

const _UAV = new Set("Q1 Q4 Q9 MQ1 MQ4 MQ9 RQ4 TB2 SHDW HERN".split(" "));

const _FAST = new Set("F16 F15 F18 FA18 F14 F22 F35 F4 F5 A10 AV8B TYPH EUFI RFAL RAFL GRIP JAS39 TOR MIR2 M2000 SU27 SU30 SU33 SU34 SU35 SU57 MG29 MIG29 MG31 J20 T38 HAWK L39 M346 T7A".split(" "));

const _OSCAT = { 2: "light", 3: "airliner", 4: "airliner", 5: "airliner", 6: "widebody", 7: "fastjet", 8: "helicopter", 9: "glider" };

const _EMCAT = { A1: "light", A2: "light", A3: "airliner", A4: "airliner", A5: "widebody", A6: "fastjet", A7: "helicopter", B1: "glider" };

function classifyAircraft(p) {
  const code = String(p.icaoType || "").trim().toUpperCase();
  if (code) {
    if (_FAST.has(code)) return "fastjet";
    if (_UAV.has(code)) return "uav";
    if (_HELI.has(code)) return "helicopter";
    if (_QUAD.has(code)) return "quadjet";
    if (_WIDE.has(code)) return "widebody";
    if (_TPROP.has(code)) return "turboprop";
    if (_GLIDER.has(code)) return "glider";
    if (_BIZ.has(code)) return "bizjet";
    if (_LIGHT.has(code)) return "light";
    return "airliner";
  }
  const cat = p.category;
  if (Number.isFinite(cat) && _OSCAT[cat]) return _OSCAT[cat];
  return _EMCAT[String(cat || "").trim().toUpperCase()] || "airliner";
}

// SVG→canvas async (una vez al arrancar; resultado se cachea en _icons3D
// y se registra en MapLibre vía addImage).

function svgToCanvas(svgStr, size) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = c.height = size;
      c.getContext("2d").drawImage(img, 0, 0, size, size);
      res(c);
    };
    img.onerror = () => res(null);
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgStr);
  });
}

function acSVG(acClass, color) {
  const body = (AC_BODIES[acClass] || AC_BODIES.airliner).replaceAll('"white"', `"${color}"`);
  return '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 96 96">' +
    `<g transform="translate(48,48)">${body}</g></svg>`;
}

// Rasteriza las 10 clases × 5 variantes → canvas cache (key "ac-class-var").
// Si el navegador no rasteriza SVG data-URL (p.ej. políticas CSP), cae a
// un plano genérico dibujado con Path2D para no dejar la capa sin imagen.

async function buildAcIcons() {
  const jobs = [];
  for (const cls of AC_CLASSES)
    for (const [v, color] of Object.entries(AC_VARIANTS))
      jobs.push(svgToCanvas(acSVG(cls, color), 48).then(c => {
        if (c) _icons3D[`ac-${cls}-${v}`] = c;
      }));
  await Promise.all(jobs);
  const n = Object.keys(_icons3D).filter(k => k.startsWith("ac-")).length;
  if (n === 0) {
    console.warn("[icons] SVG raster falló — fallback plano genérico");
    for (const cls of AC_CLASSES)
      for (const [v, color] of Object.entries(AC_VARIANTS))
        _icons3D[`ac-${cls}-${v}`] = makePlaneCanvas(color);
  } else {
    console.log(`[icons] ${n} siluetas rasterizadas`);
  }
}

// canvases reutilizables para billboards de Cesium (se crean bajo demanda)

const _icons3D = {};

function iconCanvas3D(kind, variant) {
  // aircraft: kind = "ac-{clase}-{variante}" ya rasterizado por buildAcIcons
  if (kind.startsWith("ac-"))
    return _icons3D[kind] || _icons3D["ac-airliner-amber"] ||
      (_icons3D["ac-airliner-amber"] = makePlaneCanvas(KIND_COLOR.aircraft));
  // variant: 0 normal, 1 militar/naval, 2 emergencia squawk
  const key = kind + ":" + variant;
  if (!_icons3D[key]) {
    if (kind === "vessel") {
      _icons3D[key] = makeShipCanvas(variant === 1 ? "#8a97a5" : KIND_COLOR.vessel);
    } else if (kind === "event") {
      _icons3D[key] = makeWarnCanvas();
    } else if (kind === "quake") {
      _icons3D[key] = makeQuakeCanvas();
    } else if (kind === "volcano") {
      _icons3D[key] = makeVolcanoCanvas();
    } else if (kind === "news") {
      _icons3D[key] = makeNewsCanvas();
    } else if (kind === "satellite") {
      _icons3D[key] = makeSatelliteCanvas();
    } else if (kind === "threat") {
      _icons3D[key] = makeThreatCanvas(variant);
    } else if (kind === "attack") {
      _icons3D[key] = makeAttackCanvas();
    } else {
      _icons3D[key] = _icons3D["ac-airliner-amber"] || makePlaneCanvas(KIND_COLOR.aircraft);
    }
  }
  return _icons3D[key];
}

let _atlas = null, _iconMap = null, _atlasKey = "";

// Empaqueta todos los iconos canvas (48px) en un atlas → IconLayer los
// dibuja por GPU. Se reconstruye cuando aparecen keys nuevas.

function buildAtlas() {
  const keys = Object.keys(_icons3D);
  const sig = keys.join(",");
  if (_atlas && sig === _atlasKey) return;
  _atlasKey = sig;
  const cell = 48, cols = Math.ceil(Math.sqrt(keys.length)), rows = Math.ceil(keys.length / cols);
  const c = document.createElement("canvas");
  c.width = cols * cell; c.height = rows * cell;
  const g = c.getContext("2d");
  const map2 = {};
  keys.forEach((k, i) => {
    const x = (i % cols) * cell, y = Math.floor(i / cols) * cell;
    g.drawImage(_icons3D[k], x, y);
    map2[k] = { x, y, width: cell, height: cell };
  });
  _atlas = c; _iconMap = map2;
}

// icono por entidad → key del atlas

function iconKey(p) {
  switch (p.kind) {
    case "aircraft": {
      const v = p.emerg ? "emerg" : (p.military && !p.on_ground) ? "red"
        : p.on_ground ? "gray" : (p.alt_m || 0) < 2000 ? "green" : "amber";
      return `ac-${p.acClass || "airliner"}-${v}`;
    }
    case "vessel":    return p.naval ? "vessel:1" : "vessel:0";
    case "satellite": return "satellite:0";
    case "event":     return "event:0";
    case "volcano":   return "volcano:0";
    case "news":      return "news:0";
    case "threat":    return "threat:" + (p.tiKind === "c2" ? 1 : p.tiKind === "malware_host" ? 2 : 0);
    case "attack":    return "attack:0";
    default:          return "news:0";
  }
}

function iconSize(p) {
  switch (p.kind) {
    case "aircraft":  return 20;
    case "vessel":    return 16;
    case "satellite": return 18;
    case "threat":    return p.tiKind === "scanner" ? 13 : 17;
    case "attack":    return 15;
    default:          return 14;
  }
}
export function getAtlas() { return { atlas: _atlas, mapping: _iconMap }; }
export { classifyAircraft, buildAcIcons, iconCanvas3D, buildAtlas, iconKey, iconSize };
