// scripts/catalog/duplicados_capa.js
// Fuentes de Gaia que ya son una estrella de Hoshi y no deben entrar a la capa de fondo: por source_id, por posición
// (con magnitud parecida) o porque Hoshi ya dibuja esa compañera desde star_systems.json. Lo usan
// scripts/process_gaia.js (millón de Gaia DR3 y GCNS) y scripts/build_capa_dr4.js (Gaia DR4).
//
// Cada fila que se revisa es { sid, ra, dec, plx, g, bprp, capa }: posición en grados en la época GAIA_EPOCH
// (2016,0), paralaje en mas, G y BP−RP (null si no hay). `dr3` opcional: el Gaia DR3 de una fuente de otra entrega.

import fs from 'node:fs';
import { parse } from 'csv-parse/sync';

export const RUTAS_HOSHI = {
  athyg: './data/raw/hyglike_from_athyg_v32.csv',
  stars: './data/processed/stars_15pc.json',
  identity: './data/catalog/star_identity.json',
  hosts: './data/catalog/added_hosts.json',
  systems: './data/processed/star_systems.json',
  // Registro HSB: Gaia DR3 de cada estrella de Hoshi (también las que entraron desde el registro).
  registry: './data/catalog/hsb_registro.csv',
  // Los exoplanetas que WDS o MSC listaban como compañeras (process_binaries.js).
  companerasPlaneta: './data/processed/companeras_planeta.json',
};

// Cruce por posición: radio y época
export const MATCH_RADIUS_ARCSEC = 3;
export const GAIA_EPOCH = 2016.0;    // ref_epoch de gaia_source en DR3
export const CATALOG_EPOCH = 2000.0; // AT-HYG y stars_15pc.json están en J2000
// Tolerancias de magnitud, las mismas de scripts/catalog/cruzar_gaia_posicion.py
const TOL_MAG = 1.0;          // |V(Gaia) − V(AT-HYG)| con color
const G_MINUS_V_MIN = -1.5;   // sin color: G puede ser hasta 1,5 mag más brillante que V…
const G_MINUS_V_MAX = 0.5;    // …o 0,5 mag más débil
// Compañeras que Hoshi ya dibuja desde star_systems.json (las que no son una estrella propia)
const COMP_SEP_FACTOR = 1.5;  // radio de búsqueda = 1,5 × separación máxima del sistema (UA)…
const COMP_SEP_MARGIN_ARCSEC = 3; // …más este margen por la posición del catálogo
const COMP_TOL_PLX = 0.15;    // paralaje de Gaia a ±15 % de la de la estrella principal
const COMP_TOL_MAG = 1.5;     // |V(Gaia) − V de la compañera| cuando el sistema la trae

export const DEG = Math.PI / 180;
export const MAS_TO_DEG = 1 / 3.6e6;

export function lowerBound(arr, value) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < value) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// V de Gaia según Riello et al. (2021), tabla C.2.
export function vFromGaia(g, c) {
  if (c === null) return null;
  return g - (-0.02704 + 0.01424 * c - 0.2156 * c * c + 0.01426 * c ** 3);
}

// === Estrellas que ya tiene Hoshi ===
// stars_15pc.json no guarda el source_id de Gaia; se recupera de star_identity.json
// (AT-HYG ↔ Gaia vía HIP o posición) y de added_hosts.json (anfitrionas de exoplanetas).
export function estrellasDeHoshi(rutas = RUTAS_HOSHI) {
  for (const p of [rutas.athyg, rutas.stars, rutas.identity, rutas.hosts, rutas.systems]) {
    if (!fs.existsSync(p)) throw new Error(`Falta ${p}`);
  }
  const hoshiStars = JSON.parse(fs.readFileSync(rutas.stars, 'utf-8'));
  const gaiaById = new Map();
  for (const s of JSON.parse(fs.readFileSync(rutas.identity, 'utf-8')).stars) if (s.gaia) gaiaById.set(s.i, s.gaia);
  for (const s of JSON.parse(fs.readFileSync(rutas.hosts, 'utf-8')).stars) if (s.gaia) gaiaById.set(s.i, s.gaia);
  // Gaia DR3 del registro HSB por estrella (puede diferir del de star_identity tras la revisión de Gaia).
  const registryGaia = new Map();
  if (fs.existsSync(rutas.registry)) {
    for (const r of parse(fs.readFileSync(rutas.registry, 'utf-8'), { columns: true })) if (r.gaia_dr3 && r.estado === 'activa') registryGaia.set(Number(r.hsb), r.gaia_dr3);
  }

  const knownSourceIds = new Set();
  const idBySourceId = new Map();
  const withoutId = [];
  for (const s of hoshiStars) {
    // Los miembros de cúmulos globulares (build_globulares.js) no se sacan de la capa: build_estrellas.js los deja en su
    // lugar como ocultos, para que no cambien los índices de la capa.
    if (s.dataOrigin === 'globular' || s.dataOrigin === 'famosa') continue;
    const extra = registryGaia.get(s.i);
    if (extra && extra !== gaiaById.get(s.i)) { knownSourceIds.add(extra); idBySourceId.set(extra, s.i); }
    if (!gaiaById.has(s.i) && extra) gaiaById.set(s.i, extra);
    const sid = gaiaById.get(s.i);
    if (sid) { knownSourceIds.add(sid); idBySourceId.set(sid, s.i); }
    else if (s.d > 0) withoutId.push(s); // el Sol (d = 0) no cuenta
  }

  // Para las que no tienen source_id se busca su posición J2000 y su movimiento propio en AT-HYG.
  // Las anfitrionas añadidas sin Gaia no están en AT-HYG: se usa la dirección de x, y, z sin movimiento propio.
  const athyg = new Map();
  for (const r of parse(fs.readFileSync(rutas.athyg, 'utf-8'), { columns: true, skip_empty_lines: true })) {
    athyg.set(parseInt(r.id), r);
  }
  const num = v => (v === undefined || v === '' ? null : Number(v));
  function positionAtGaiaEpoch(s) {
    const r = athyg.get(s.i);
    let ra, dec, pmra = 0, pmdec = 0, v;
    if (r) {
      ra = Number(r.ra) * 15;
      dec = Number(r.dec);
      pmra = num(r.pmra) ?? 0;   // mas/año, ya multiplicado por cos(dec) como en Hipparcos
      pmdec = num(r.pmdec) ?? 0;
      v = num(r.mag);
    } else {
      ra = ((Math.atan2(s.y, s.x) / DEG) + 360) % 360;
      dec = Math.asin(s.z / s.d) / DEG;
      v = s.m + 5 * Math.log10(s.d) - 5;
    }
    // Llevar la posición a la época de Gaia (2016,0) con el movimiento propio.
    const dt = GAIA_EPOCH - CATALOG_EPOCH;
    const cosDec = Math.max(Math.cos(dec * DEG), 1e-9);
    return { i: s.i, ra: ra + (pmra * dt * MAS_TO_DEG) / cosDec, dec: dec + pmdec * dt * MAS_TO_DEG, v };
  }
  const probes = withoutId.map(positionAtGaiaEpoch);
  // Las fuentes de GCNS se comparan por posición con todas las estrellas de Hoshi: una brillante de Hoshi
  // puede estar enlazada a otro source_id (o a uno dudoso) y no debe aparecer otra vez en la capa.
  const probesGcns = hoshiStars.filter(s => s.d > 0).map(positionAtGaiaEpoch);

  // Sistemas con compañeras dibujadas, más los exoplanetas que WDS o MSC listaban como compañeras: su punto es el planeta.
  const sistemasCapa = JSON.parse(fs.readFileSync(rutas.systems, 'utf-8'));
  if (fs.existsSync(rutas.companerasPlaneta)) {
    for (const [id, planetas] of Object.entries(JSON.parse(fs.readFileSync(rutas.companerasPlaneta, 'utf-8')))) {
      sistemasCapa[id] = { ...(sistemasCapa[id] || {}), planetas };
    }
  }
  return { hoshiStars, gaiaById, knownSourceIds, idBySourceId, withoutId, probes, probesGcns, sistemasCapa, positionAtGaiaEpoch };
}

// === Duplicados ===
// duplicate[k]: 0 si la fila k es nueva; 1 por source_id, 2 por posición, 3 compañera. duplicateOf[k]: la estrella de Hoshi.
// `contraTodas(fila)`: si la fila se compara por posición con todas las estrellas de Hoshi y no solo con las que no
// tienen source_id (por omisión, las de GCNS).
export function marcarDuplicados(rows, hoshi, { contraTodas = r => r.capa === 'gcns' } = {}) {
  const { hoshiStars, gaiaById, knownSourceIds, idBySourceId, probes, probesGcns, sistemasCapa, positionAtGaiaEpoch } = hoshi;
  // 3a. Por source_id.
  const duplicate = new Uint8Array(rows.length);
  // Motivo (1 = source_id, 2 = posición, 3 = compañera) y estrella de Hoshi de cada duplicado.
  const duplicateOf = new Float64Array(rows.length);
  let dupById = 0;
  rows.forEach((r, k) => {
    const sid = r.dr3 ?? r.sid;
    if (knownSourceIds.has(sid)) { duplicate[k] = 1; duplicateOf[k] = idBySourceId.get(sid); dupById++; }
  });

  // 3b. Por posición (con las estrellas de Hoshi sin source_id y, si `contraTodas`, con todas): a menos de
  // MATCH_RADIUS_ARCSEC en la época 2016,0 y con magnitud parecida.
  const byDec = rows.map((_, k) => k).sort((a, b) => rows[a].dec - rows[b].dec);
  const decs = Float64Array.from(byDec, k => rows[k].dec);
  const radiusDeg = MATCH_RADIUS_ARCSEC / 3600;
  let dupByPosition = 0;
  for (const [lista, sonTodas] of [[probes, false], [probesGcns, true]]) for (const p of lista) {
    if (p.v === null || !Number.isFinite(p.v)) continue;
    for (let j = lowerBound(decs, p.dec - radiusDeg); j < decs.length && decs[j] <= p.dec + radiusDeg; j++) {
      const k = byDec[j], r = rows[k];
      if (duplicate[k] || (sonTodas && !contraTodas(r))) continue;
      const dra = (((r.ra - p.ra + 540) % 360) - 180) * Math.cos(p.dec * DEG);
      if (Math.hypot(dra, r.dec - p.dec) > radiusDeg) continue;
      const vg = vFromGaia(r.g, r.bprp);
      const ok = vg !== null ? Math.abs(vg - p.v) <= TOL_MAG : (r.g - p.v >= G_MINUS_V_MIN && r.g - p.v <= G_MINUS_V_MAX);
      if (ok) { duplicate[k] = 2; duplicateOf[k] = p.i; dupByPosition++; }
    }
  }

  // 3c. Compañeras de binarias. star_systems.json dibuja compañeras que no están en stars_15pc.json
  // (las que no tienen «cid»), a partir de WDS, ORB6 y MSC. Las «hidden» no se dibujan y no cuentan. Si Gaia las resuelve aparecerían dobles.
  // Se descarta toda estrella de Gaia que esté alrededor de la principal dentro de la separación del
  // sistema (rho, o a·(1 + e) para las órbitas, ambas en UA), con la misma paralaje y, si el sistema
  // trae la magnitud V de la compañera, con un brillo compatible.
  const hoshiById = new Map(hoshiStars.map(s => [s.i, s]));
  let dupByCompanion = 0;
  for (const [id, system] of Object.entries(sistemasCapa)) {
    const host = hoshiById.get(Number(id));
    // También cuentan las compañeras que sí son estrella de Hoshi pero no tienen fuente Gaia
    // propia (sin enlace, o enlazadas a la misma fuente que la principal, como p Eridani A y B).
    const hostSid = gaiaById.get(Number(id));
    const comps = [...(system.comps ?? []), ...(system.planetas ?? [])].filter(c => c.cid === undefined || !gaiaById.get(c.cid) || gaiaById.get(c.cid) === hostSid);
    if (!host || !(host.d > 0) || comps.length === 0) continue;
    const maxSepAu = Math.max(...comps.map(c => Math.max(c.rho ?? 0, (c.a ?? 0) * (1 + (c.e ?? 0)))));
    if (!(maxSepAu > 0)) continue;
    const compV = comps.map(c => c.v).filter(Number.isFinite);
    const p = positionAtGaiaEpoch(host);
    const hostPlx = 1000 / host.d;
    const rDeg = (COMP_SEP_FACTOR * maxSepAu / host.d + COMP_SEP_MARGIN_ARCSEC) / 3600;
    for (let j = lowerBound(decs, p.dec - rDeg); j < decs.length && decs[j] <= p.dec + rDeg; j++) {
      const k = byDec[j], r = rows[k];
      if (duplicate[k]) continue;
      const dra = (((r.ra - p.ra + 540) % 360) - 180) * Math.cos(p.dec * DEG);
      if (Math.hypot(dra, r.dec - p.dec) > rDeg) continue;
      if (Math.abs(r.plx - hostPlx) / hostPlx > COMP_TOL_PLX) continue;
      const vg = vFromGaia(r.g, r.bprp);
      if (compV.length && vg !== null && Math.min(...compV.map(v => Math.abs(vg - v))) > COMP_TOL_MAG) continue;
      duplicate[k] = 3;
      duplicateOf[k] = Number(id);
      dupByCompanion++;
    }
  }
  return { duplicate, duplicateOf, dupById, dupByPosition, dupByCompanion };
}
