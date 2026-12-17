/* motion.js — modelo de movimiento por track (port de GEV flights/motion.js).
   Tres piezas:
   1. Buffer de fixes reales por track (últimos N reportes del feed).
   2. Posición mostrada = interpolación entre fixes en t_render = now-DELAY.
      Nunca extrapola cuando puede interpolar → cero saltos por ruido.
   3. Si t_render va más allá del último fix: extrapolación por ARCO DE GIRO
      CONSTANTE (rate estimado del Δheading entre los 2 últimos fixes) —
      un avión en viraje estándar no se desvía ~90° como con extrapolación
      recta. Además corrección decaída: cuando llega un fix que no cuadra
      con la extrapolación, la corrección se aplica desvaneciéndose ~2s,
      así el icono nunca "teleporta". */

const RENDER_DELAY_MS = 8000;   // dibuja 8s en el pasado → casi siempre interpola
const CORR_MS = 2000;           // ventana de decaimiento de corrección
const MAX_FIXES = 8;
const MAX_EXTRAP_S = 150;       // más allá el error es irreal
const TURN_CLAMP = 0.055;       // rad/s ≈ 3.1°/s (viraje estándar)

const MOVING = new Set(["aircraft", "vessel", "satellite"]);
const buf = new Map(); // id -> {fixes:[{t,lon,lat,alt,hdg,v}], corr:{t0,dLon,dLat}}

function wrapDeg(d) {
  d = d % 360;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return d;
}

// Registra el fix real de un track (llamado desde enrich en cada update).
export function pushFix(p) {
  if (!MOVING.has(p.kind)) return;
  const t = p._t || Date.now();
  let e = buf.get(p.id);
  if (!e) { e = { fixes: [], corr: null }; buf.set(p.id, e); }
  const fx = e.fixes;
  const last = fx[fx.length - 1];
  // dedupe por timestamp: mismo instante → reemplaza, no duplica
  if (last && Math.abs(last.t - t) < 1000) {
    fx[fx.length - 1] = { t, lon: p._lon, lat: p._lat, alt: p.alt_m || 0,
                          hdg: p.heading_deg || 0, v: p.speed_ms || 0 };
    return;
  }
  // corrección decaída: captura cuánto difiere el fix nuevo de lo que
  // estábamos mostrando; displayPos la aplica desvaneciéndola en CORR_MS
  const before = computePos(p, Date.now());
  fx.push({ t, lon: p._lon, lat: p._lat, alt: p.alt_m || 0,
            hdg: p.heading_deg || 0, v: p.speed_ms || 0 });
  if (fx.length > MAX_FIXES) fx.shift();
  const after = computePos(p, Date.now());
  e.corr = { t0: Date.now(), dLon: before[0] - after[0], dLat: before[1] - after[1] };
  p._fx = e; // referencia para displayPos
}

export function dropTrack(id) { buf.delete(id); }

// Extrapolación por arco de giro constante en plano local (ENU simplificado).
// hdg en grados desde el norte; E = v·sin(hdg), N = v·cos(hdg).
// Con ω rad/s: ∫E = (v/ω)(cos h0 − cos h1), ∫N = (v/ω)(sin h1 − sin h0).
function extrapolate(fx, rt) {
  const l = fx[fx.length - 1];
  const dt = Math.min((rt - l.t) / 1000, MAX_EXTRAP_S);
  if (l.v < 2 || dt <= 0) return [l.lon, l.lat, l.hdg];
  let w = 0;
  if (fx.length >= 2) {
    const a = fx[fx.length - 2];
    const dts = (l.t - a.t) / 1000;
    if (dts > 0.5)
      w = Math.max(-TURN_CLAMP, Math.min(TURN_CLAMP,
          (wrapDeg(l.hdg - a.hdg) * Math.PI / 180) / dts));
  }
  const h0 = l.hdg * Math.PI / 180;
  let dE, dN, hdg;
  if (Math.abs(w) < 1e-4) {
    const d = l.v * dt;
    dE = d * Math.sin(h0); dN = d * Math.cos(h0); hdg = l.hdg;
  } else {
    const h1 = h0 + w * dt, R = l.v / w;
    dE = R * (Math.cos(h0) - Math.cos(h1));
    dN = R * (Math.sin(h1) - Math.sin(h0));
    hdg = l.hdg + w * dt * 180 / Math.PI;
  }
  const mLat = 111320, mLon = mLat * Math.cos(l.lat * Math.PI / 180) || mLat;
  return [l.lon + dE / mLon, l.lat + dN / mLat, hdg];
}

// posición en el instante de render (now-DELAY), sin corrección
function computePos(p, now) {
  const e = p._fx || buf.get(p.id);
  const rt = now - RENDER_DELAY_MS;
  if (!e || !e.fixes.length || !MOVING.has(p.kind))
    return [p._lon, p._lat, p.heading_deg || 0];
  const fx = e.fixes;
  if (rt <= fx[0].t) return [fx[0].lon, fx[0].lat, fx[0].hdg];
  for (let i = fx.length - 1; i >= 0; i--) {
    if (fx[i].t <= rt) {
      if (i === fx.length - 1) return extrapolate(fx, rt);
      const a = fx[i], b = fx[i + 1];
      const u = (rt - a.t) / Math.max(1, b.t - a.t);
      return [a.lon + (b.lon - a.lon) * u,
              a.lat + (b.lat - a.lat) * u,
              a.hdg + wrapDeg(b.hdg - a.hdg) * u];
    }
  }
  const f0 = fx[0];
  return [f0.lon, f0.lat, f0.hdg];
}

// Posición mostrada: computePos + corrección decaída. Devuelve array
// reutilizable p._pos [lon, lat] (deck.gl toma el 3er elemento como
// altura → el rumbo va aparte en p._hdg).
export function displayPos(p) {
  const now = Date.now();
  if (p._posT === now && p._pos) return p._pos; // mismo frame → misma pos
  const pos = p._pos || (p._pos = [0, 0]);
  const base = computePos(p, now);
  pos[0] = base[0]; pos[1] = base[1];
  p._hdg = base[2];
  const e = p._fx || buf.get(p.id);
  const c = e && e.corr;
  if (c) {
    const k = 1 - (now - c.t0) / CORR_MS;
    if (k > 0) { pos[0] += c.dLon * k; pos[1] += c.dLat * k; }
    else e.corr = null;
  }
  p._posT = now;
  return pos;
}
