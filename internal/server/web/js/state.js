// state.js — estado compartido y constantes del frontend.
import { classifyAircraft } from "./icons.js";
import { SQUAWK_ALERTS } from "./util.js";
import { pushFix } from "./motion.js";

export const state = {
  tracks: new Map(),   // id -> GeoJSON feature
  cameras: new Map(),  // id -> GeoJSON feature
  trails: new Map(),   // id -> [[lon,lat,alt], ...]
  wsOk: false,
  dirtyT: true, dirtyC: true, dirtyTr: true, dirty3D: true,
  _trAt: 0, _3dAt: 0,
  cfg: {}, map: null, mapReady: false,
  viewer: null, is3d: false, selectedTrack: null,
  feeds: {}, // source -> {fresh_s, count} desde /api/status
  authed: false, authEnabled: false, authUser: "", // sesión premium (auth.go)
  replaying: false, replayAt: 0, // modo replay: el mapa muestra el pasado
  view: "map",    // "map" | "analytics" — qué hijo de #stage está visible
  airports: null, // FeatureCollection estático (openflights)
  selCard: null, // {popup?, el, id} — ficha abierta que sigue al track
  meteo: { pts: [], at: 0, world: null, local: null }, // campos meteo (meteo.js)
};
export const TRAIL_REFRESH_MS = 45000;
export const visible = { aircraft: true, vessel: true, camera: true, event: true, quake: true, volcano: true, news: true, satellite: true, threat: true, attack: true, airport: true, meteo: false, radar: false, parts: false };
export const ALT_EXAG = 8;

export const KIND_COLOR = {
  aircraft: "#ffb020", vessel: "#38a5ff", event: "#ff8c2a",
  quake: "#ff5a5a", volcano: "#ff8800", news: "#39f5df",
  satellite: "#a78bfa", threat: "#ff3b5c", attack: "#ff2244",
};

// Exageración vertical por kind: aviones ×8 (visibles a zoom global),
// satélites ×1 (altitud real — ISS ~420km queda por encima de los aviones),
// barcos/eventos ×1 (superficie).

export function altExag(kind) { return kind === "aircraft" ? ALT_EXAG : 1; }

export const EMPTY_FC = { type: "FeatureCollection", features: [] };

/* ---------- filtro premium (gated a sesión) ----------
   Modo whitelist: active=true → solo pasan tracks que cumplan TODOS
   los criterios marcados (military|naval se OR-ean entre sí:
   DEFENSA-NAVAL = ambos on). Capa visible por kind sigue mandando. */
export const propFilter = {
  active: false,
  military: false,
  naval: false,
  country: "",   // ISO2 — "VE", "US"…
  source: "",    // meta.source del feed (adsb, ais, threatintel…)
  q: "",         // búsqueda tipada: nombre·icao·mmsi·tipo·país·squawk·ip…
};

export function passesFilter(p) {
  if (!visible[p.kind]) return false;
  if (!propFilter.active) return true;
  const wantMil = propFilter.military, wantNav = propFilter.naval;
  if ((wantMil || wantNav) && !(wantMil && p.military || wantNav && p.naval)) return false;
  if (propFilter.country && p.iso !== propFilter.country.toUpperCase()) return false;
  if (propFilter.source && (p.meta?.source || "") !== propFilter.source) return false;
  if (propFilter.q && !(p._search || "").includes(propFilter.q)) return false;
  return true;
}

export const COUNTRY_ISO = {
  "United States": "US", "United Kingdom": "GB", "Germany": "DE", "France": "FR",
  "Spain": "ES", "Italy": "IT", "Netherlands": "NL", "Belgium": "BE", "Austria": "AT",
  "Switzerland": "CH", "Portugal": "PT", "Ireland": "IE", "Poland": "PL", "Sweden": "SE",
  "Norway": "NO", "Denmark": "DK", "Finland": "FI", "Iceland": "IS", "Greece": "GR",
  "Turkey": "TR", "Russia": "RU", "Ukraine": "UA", "Romania": "RO", "Bulgaria": "BG",
  "Hungary": "HU", "Czech Republic": "CZ", "Czechia": "CZ", "Slovakia": "SK", "Croatia": "HR",
  "Serbia": "RS", "Slovenia": "SI", "Estonia": "EE", "Latvia": "LV", "Lithuania": "LT",
  "Canada": "CA", "Mexico": "MX", "Brazil": "BR", "Argentina": "AR", "Chile": "CL",
  "Colombia": "CO", "Peru": "PE", "Venezuela": "VE", "Ecuador": "EC", "Bolivia": "BO",
  "Paraguay": "PY", "Uruguay": "UY", "Panama": "PA", "Costa Rica": "CR", "Cuba": "CU",
  "Dominican Republic": "DO", "Puerto Rico": "PR", "Guatemala": "GT", "Bahamas": "BS",
  "Jamaica": "JM", "Trinidad and Tobago": "TT", "Barbados": "BB", "China": "CN",
  "Japan": "JP", "South Korea": "KR", "India": "IN", "Indonesia": "ID", "Malaysia": "MY",
  "Singapore": "SG", "Thailand": "TH", "Vietnam": "VN", "Philippines": "PH", "Taiwan": "TW",
  "Hong Kong": "HK", "Bangladesh": "BD", "Pakistan": "PK", "Sri Lanka": "LK", "Nepal": "NP",
  "Saudi Arabia": "SA", "United Arab Emirates": "AE", "Qatar": "QA", "Kuwait": "KW",
  "Bahrain": "BH", "Oman": "OM", "Iran": "IR", "Iraq": "IQ", "Israel": "IL", "Jordan": "JO",
  "Lebanon": "LB", "Egypt": "EG", "Morocco": "MA", "Algeria": "DZ", "Tunisia": "TN",
  "Libya": "LY", "Nigeria": "NG", "Kenya": "KE", "Ethiopia": "ET", "South Africa": "ZA",
  "Ghana": "GH", "Senegal": "SN", "Cape Verde": "CV", "Australia": "AU", "New Zealand": "NZ",
  "Fiji": "FJ", "Papua New Guinea": "PG", "Kazakhstan": "KZ", "Uzbekistan": "UZ",
  "Azerbaijan": "AZ", "Georgia": "GE", "Armenia": "AM", "Moldova": "MD", "Belarus": "BY",
  "Albania": "AL", "North Macedonia": "MK", "Bosnia and Herzegovina": "BA", "Kosovo": "XK",
  "Montenegro": "ME", "Malta": "MT", "Cyprus": "CY", "Luxembourg": "LU", "Monaco": "MC",
  "Andorra": "AD", "Liechtenstein": "LI", "Greenland": "GL", "Bermuda": "BM",
  "Cayman Islands": "KY", "Aruba": "AW", "Curacao": "CW", "Mauritius": "MU", "Maldives": "MV",
  // estados de abanderamiento (MID/MMSI)
  "Panama": "PA", "Liberia": "LR", "Marshall Islands": "MH", "Malta": "MT",
  "Antigua and Barbuda": "AG", "Saint Vincent and the Grenadines": "VC",
  "Belize": "BZ", "Barbados": "BB", "Faroe Islands": "FO", "Gibraltar": "GI",
  "Anguilla": "AI", "Montserrat": "MS", "Turks and Caicos Islands": "TC",
  "Dominica": "DM", "Grenada": "GD", "Saint Kitts and Nevis": "KN",
  "North Korea": "KP", "Kyrgyzstan": "KG", "Turkmenistan": "TM", "Palestine": "PS",
  "Brunei": "BN", "Myanmar": "MM", "Cambodia": "KH", "Cook Islands": "CK",
  "Kiribati": "KI", "Nauru": "NR", "Niue": "NU", "Northern Mariana Islands": "MP",
  "Palau": "PW", "Tonga": "TO", "Tuvalu": "TV", "Vanuatu": "VU",
  "Solomon Islands": "SB", "Samoa": "WS", "Angola": "AO", "Benin": "BJ",
  "Botswana": "BW", "Burkina Faso": "BF", "Burundi": "BI", "Cameroon": "CM",
  "Central African Republic": "CF", "Chad": "TD", "Comoros": "KM",
  "Republic of the Congo": "CG", "DR Congo": "CD", "Djibouti": "DJ",
  "Equatorial Guinea": "GQ", "Eritrea": "ER", "Eswatini": "SZ", "Gabon": "GA",
  "Gambia": "GM", "Guinea-Bissau": "GW", "Ivory Coast": "CI", "Lesotho": "LS",
  "Madagascar": "MG", "Malawi": "MW", "Mali": "ML", "Mauritania": "MR",
  "Mozambique": "MZ", "Namibia": "NA", "Niger": "NE", "Rwanda": "RW",
  "Sao Tome and Principe": "ST", "Seychelles": "SC", "Sierra Leone": "SL",
  "Somalia": "SO", "South Sudan": "SS", "Sudan": "SD", "Tanzania": "TZ",
  "Togo": "TG", "Uganda": "UG", "Zambia": "ZM", "Zimbabwe": "ZW",
  "Guyana": "GY", "Suriname": "SR", "Micronesia": "FM", "Laos": "LA",
  "Mongolia": "MN", "Yemen": "YE", "Bhutan": "BT", "Syria": "SY",
  "Oman": "OM", "San Marino": "SM", "Montenegro": "ME",
  // completan la tabla MID de ais.go (todo MID → ISO → bandera)
  "El Salvador": "SV", "Haiti": "HT", "Honduras": "HN", "Nicaragua": "NI",
  "Tajikistan": "TJ",
};

// shipType AIS (código) → nombre buscable: "tanquero", "pesquero"…
// El filtro de texto matchea contra esto, no solo contra el número.
function shipTypeName(t) {
  if (t >= 80 && t <= 89) return "tanquero tanker";
  if (t >= 70 && t <= 79) return "carga cargo";
  if (t >= 60 && t <= 69) return "pasajeros passenger ferry";
  if (t === 55) return "naval guardacostas ley coast guard enforcement";
  if (t >= 50 && t <= 59) return "especial sar ley piloto";
  if (t === 30) return "pesquero fishing";
  if (t === 35) return "naval militar warship";
  if (t === 36 || t === 37) return "velero recreo sailing";
  if (t >= 31 && t <= 34) return "remolque tug draga";
  return t ? "otro" : "";
}

// NavigationalStatus AIS (clase A) → texto. 15 = indefinido, -1 = sin
// campo (clase B no lo reporta). La tabla oficial ITU-R M.1371.
const NAV_STATUS = [
  "en navegación (motor)", "fondeado", "sin gobierno", "maniobra restringida",
  "restringido por calado", "amarrado", "encallado", "pescando",
  "navegando a vela", "reservado", "reservado", "reservado",
  "reservado", "reservado", "ais-sart",
];
export function navStatusName(ns) {
  return ns >= 0 && ns <= 14 ? NAV_STATUS[ns] : "";
}

// Precompute: meta -> propiedades PRIMITIVAS.
// OJO: GeoJSON→tile de MapLibre descarta objetos anidados — p.meta NO llega
// al feature clickeado. Todo lo usado por estilos/popups va a top-level.

export function enrich(f) {
  const p = f.properties;
  const m = p.meta || {};
  p.iso = m.country ? COUNTRY_ISO[m.country] : "";
  p.countryName = m.country || "";
  p.military = !!m.military || m.shipType === 35; // feed mil + buques de guerra AIS
  p.naval = m.shipType === 35 || m.shipType === 55; // AIS 35 militar · 55 guardacostas
  p.reg = m.reg || "";
  p.icaoType = m.icaoType || "";
  p.squawk = m.squawk || "";
  p.shipName = m.name || "";
  p.shipDest = m.destination || "";
  p.shipType = m.shipType || 0;
  p.imo = m.imo || 0;
  p.shipCall = m.callsign || "";   // indicativo radio (clase A y B report-B)
  p.shipDims = m.dimensions || "";
  p.eta = m.eta && m.eta !== "00-00 00:00" ? m.eta : ""; // centinela AIS = sin ETA
  p.draught = m.draught || 0;      // calado máx. declarado (m)
  p.navStatus = m.navStatus == null ? -1 : m.navStatus; // -1 = sin dato (clase B)
  p.hdgTrue = m.hdg_true == null ? -1 : m.hdg_true;     // proa real (≠ COG)
  p.rot = m.rot == null ? null : m.rot;                 // vel. de giro °/min
  p.headline = m.headline || "";
  p.severity = m.severity || "";
  p.area = m.area || "";
  p.emerg = SQUAWK_ALERTS[p.squawk] || "";
  // capas de eventos globales (usgs/gdelt/volcanoes)
  p.mag = m.mag || 0;
  p.place = m.place || "";
  p.alertLevel = m.alert_level || "";
  p.depthKm = m.depth_km || 0;
  p.url = m.url || "";
  p.domain = m.domain || "";
  p.synopsis = m.synopsis || "";
  p.acClass = p.kind === "aircraft"
    ? classifyAircraft({ icaoType: m.icaoType, category: m.category }) : "";
  p.norad = m.norad || "";
  p.altKm = m.alt_km || 0;
  p.velKms = m.velocity_kms || 0;
  // ciber defensa: IOCs (feeds) y ataques (hostwatch)
  p.ip = m.ip || "";
  p.tiFeed = m.feed || "";
  p.tiKind = m.tiKind || "";
  p.malware = m.malware || "";
  p.port = m.port || 0;
  p.isp = m.isp || "";
  p.city = m.city || "";
  p.hits = m.hits || 0;
  p.via = m.via || "";
  p.dstLat = m.dst_lat || 0;
  p.dstLon = m.dst_lon || 0;
  // sismos estilo USGS: bandas oficiales + radio ∝ magnitud + flag "reciente"
  if (p.kind === "quake") {
    p.mag = m.mag || 0;
    p.tsunami = !!m.tsunami;
    p.magColor = p.mag >= 6 ? "#b91c1c" : p.mag >= 4.5 ? "#ef4444"
      : p.mag >= 3 ? "#eab308" : "#10b981";
    p.magR = Math.max(p.mag * 2, 5);
    const tq = Date.parse(p.updated_at) || 0;
    p.recent = (Date.now() - tq) < 3600000;
    const dnum = p.depthKm || 0;
    p.magIntensity = Math.max(p.mag / 6, 0.5) * Math.max(1 - dnum / 300, 0.3);
  }
  // dead reckoning: guarda el fix real para extrapolar entre updates
  p._lon = f.geometry.coordinates[0];
  p._lat = f.geometry.coordinates[1];
  p._t = Date.parse(p.updated_at) || Date.now();
  pushFix(p); // buffer de fixes → interpolación
  p.label = p.callsign || "";
  if (!p.label && (p.kind === "threat" || p.kind === "attack")) p.label = p.ip;
  p.label3d = (p.iso ? p.iso + " " : "") + (p.callsign || "");
  // índice de búsqueda tipada (FILTROS ◈): f.id lleva el ICAO24/MMSI del feed
  p._search = [
    f.id, p.callsign, p.shipName, p.reg, p.icaoType, p.acClass,
    shipTypeName(p.shipType), String(p.shipType || ""), String(p.imo || ""),
    p.iso, p.countryName, p.squawk, p.emerg, p.kind, p.shipDest, p.shipCall,
    navStatusName(p.navStatus), p.headline, p.place, p.ip, p.malware, p.domain, p.city,
  ].join(" ").toLowerCase();
  return f;
}

// Predice posición actual extrapolando rumbo+velocidad desde el último fix.
// Los feeds llegan cada 15-45s; sin esto los iconos saltan a pasos largos.
// Cap a 120s: más allá el error crece demasiado.
