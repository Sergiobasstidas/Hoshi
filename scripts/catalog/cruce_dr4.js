// scripts/catalog/cruce_dr4.js
// Cruza las listas de data/catalog/dr4 con lo descargado de Gaia DR4 (scripts/catalog/descargar_dr4.py) y escribe
// propuestas para revisar. No cambia el catálogo: aplicar algo requiere la decisión de Sergio (pendiente G-01).
//
//  Contraparte DR4 de cada source_id de DR3: la tabla dr3_neighbourhood (ESA pide no suponer que el número se
//  conserva). Se toma la fila con probable_match; si hay varias, la que conserva el número; si no, «ambigua». Sin
//  Gaia DR3, la de hipparcos2_best_neighbour de DR4 con un solo vecino. En las binarias, si DR3 veía una sola fuente
//  y DR4 separa las dos estrellas (ningún vecino es probable_match), vale el par resuelto de DR4 formado por dos
//  vecinos que calce con la separación y el ángulo previstos por ORB6 (o el único par, si la órbita no da previsión);
//  la más brillante en G hace de primaria.
//
//  Distancia (D-014: 1/paralaje medida, sin modelos ni la corrección `tentative_parallax_bias`, que solo se anota):
//  paralaje/error > 10, RUWE < 1,4, G ≥ 4 y astrometría no marcada como poco fiable. Si la RUWE es alta pero DR4
//  publica una solución orbital (nss_two_body_orbit, tipo Orbital*) con paralaje/error > 10, vale esa paralaje.
//  DR4 deja la RUWE vacía cuando la astrometría de gaia_source no sale del ajuste de estrella simple
//  (`astrometry_origin`): si sale de una solución orbital (nss_two_body_orbit, nss_multiple_orbits) vale; si sale de
//  otra (entorno, campo denso, aceleración sin «jerk», VIM), sin RUWE no hay cómo comprobar el ajuste y no se usa.
//
//  Binarias: masa total dinámica a³/P² con el semieje de ORB6 en segundos de arco y la paralaje de DR4. Reparto de
//  masas solo con medidas dinámicas de DR4, por orden:
//   1. nss_resolved_pair con aceleración (ResolvedPairAcceleration o ResolvedPairJerk): q = M2/(M1+M2) de
//      `fractional_mass_from_acceleration`, sin las marcas STOCHA, EFF ni EXTRQ y con CURV; el par tiene que ser el
//      de ORB6 (la compañera por su Gaia, o separación y ángulo previstos por la órbita para la época de DR4).
//   2. nss_masses con m1 y m2 sin `m1_ref` (ambas masas salen de las órbitas, no de isócronas), si el período de la
//      órbita NSS calza ±5 % con el de ORB6.
//   3. nss_two_body_orbit con `mass_ratio` (m2/m1) y período ±5 % del de ORB6.
//  Una órbita NSS de otro período es un subsistema interior: se anota, no reparte la masa de la órbita visual.
//
// Uso: node scripts/catalog/cruce_dr4.js [--crudo data/raw/gaia_dr4] [--salida data/catalog/dr4]

import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'csv-parse/sync';
import { apparentPosition } from '../../src/scene/visualBinary.js';
import { aCsv, LISTA_BINARIAS, LISTA_DISTANCIAS, DIR_DR4 } from './dr4_listas.js';

export const SNR_MIN = 10;
export const RUWE_MAX = 1.4;
export const G_MIN = 4; // igual que G_SATURA de fusion.js
export const DISCREPANCIA = 0.1;
export const PERIODO_TOL = 0.05;
// Época de referencia de DR4 (J2017.5), en MJD.
export const EPOCA_DR4_MJD = 51544.5 + 17.5 * 365.25;
const TOL_SEP_REL = 0.3, TOL_SEP_MIN_MAS = 100, TOL_PA = 25;

const num = v => (v === undefined || v === null || v === '' ? null : Number(v));
export const verdadero = v => /^(true|t|1)$/i.test(String(v ?? '').trim());
const red = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(v) ? '' : +v.toPrecision(d + 2));

// Vector booleano de physical_flags en cualquiera de las formas en que lo puede escribir el CSV del archivo.
export function banderas(texto) {
  return (String(texto ?? '').match(/true|false|\b[01]\b/gi) ?? []).map(verdadero);
}
const RANURAS_PAR = { STOCHA: 0, EFF: 1, EXTRQ: 2, CURV: 3 };

export function leerCsv(ruta) {
  if (!fs.existsSync(ruta)) return [];
  return parse(fs.readFileSync(ruta, 'utf8'), { columns: true, skip_empty_lines: true });
}

// ------------------------------------------------------------------ contrapartes

export function indexarVecinos(filas) {
  const por = new Map();
  for (const f of filas) {
    if (!por.has(f.dr3_source_id)) por.set(f.dr3_source_id, []);
    por.get(f.dr3_source_id).push(f);
  }
  return por;
}

// { fila, estado } para un source_id de DR3.
export function contraparte(dr3, vecinos) {
  if (!dr3) return { fila: null, estado: 'sin Gaia DR3' };
  const filas = vecinos.get(String(dr3)) ?? [];
  if (!filas.length) return { fila: null, estado: 'sin vecino en DR4' };
  const probables = filas.filter(f => verdadero(f.probable_match));
  const mismo = filas.find(f => f.source_id === String(dr3));
  if (probables.length === 1) return { fila: probables[0], estado: probables[0].source_id === String(dr3) ? 'mismo número' : 'número nuevo' };
  if (probables.length > 1) {
    const igual = probables.find(f => f.source_id === String(dr3));
    return igual ? { fila: igual, estado: 'mismo número (varios probables)' } : { fila: null, estado: `ambigua (${probables.length} probables)` };
  }
  return mismo ? { fila: mismo, estado: 'mismo número sin probable_match' } : { fila: null, estado: 'vecinos sin probable_match' };
}

export function contraparteHip(hip, hipDr4) {
  if (!hip) return { fila: null, estado: 'sin HIP' };
  if (!hipDr4) return { fila: null, estado: 'sin la tabla de Hipparcos de DR4' };
  const filas = hipDr4.filter(f => f.original_ext_source_id === String(hip));
  if (filas.length !== 1) return { fila: null, estado: filas.length ? 'HIP con varias fuentes' : 'HIP sin fuente en DR4' };
  if (num(filas[0].number_of_neighbours) > 1) return { fila: null, estado: `HIP dudoso (${filas[0].number_of_neighbours} vecinos)` };
  return { fila: filas[0], estado: 'por HIP' };
}

// ------------------------------------------------------------------ paralaje

// Orígenes de la astrometría de gaia_source DR4 que ya son una solución orbital (ahí la RUWE viene vacía).
export const ORIGEN_ORBITAL = new Set(['nss_two_body_orbit', 'nss_multiple_orbits']);

// Soluciones de nss_two_body_orbit que traen órbita astrométrica (y con ella su propia paralaje).
const ORBITA_ASTROMETRICA = /^(orbital|astrospectro)/i;

// { plx, err, fuente, motivo } con la mejor paralaje medida de una fuente DR4 (o motivo si no hay).
// Error conocido de DR4 (ESA, «Missing proper motion and parallax for nearly 3 million binary sources»): las fuentes
// cuya astrometría sale de una solución JerkColour vienen en gaia_source sin paralaje; la de esa solución, con su
// propia RUWE, está en nss_acceleration_astro y se juzga con la misma regla.
export function paralajeDr4(g, orbitas = [], aceleraciones = []) {
  if (!g) return { plx: null, motivo: 'sin contraparte' };
  if (!(num(g.parallax) > 0) && g.astrometry_origin === 'nss_acceleration_astro') {
    const a = aceleraciones.find(x => num(x.parallax) > 0);
    if (a) {
      const p = paralajeDr4({ ...g, parallax: a.parallax, parallax_error: a.parallax_error, ruwe: a.ruwe, astrometry_origin: '' }, orbitas);
      return p.plx ? { ...p, fuente: `nss_acceleration_astro DR4 (${a.solution_type})` } : p;
    }
  }
  const plx = num(g.parallax), err = num(g.parallax_error), G = num(g.phot_g_mean_mag), ruwe = num(g.ruwe);
  const origen = g.astrometry_origin || '';
  const fallos = [];
  if (!(plx > 0 && err > 0)) fallos.push('sin paralaje');
  else if (!(plx / err > SNR_MIN)) fallos.push(`paralaje/error ${(plx / err).toFixed(1)} ≤ ${SNR_MIN}`);
  if (G === null || G < G_MIN) fallos.push(`G ${G ?? 'sin dato'} < ${G_MIN}`);
  if (verdadero(g.unreliable_astrometry)) fallos.push('astrometría marcada poco fiable');
  if (fallos.length === 0 && ruwe === null && ORIGEN_ORBITAL.has(origen)) {
    return { plx, err, fuente: `gaia_source DR4 (astrometría de ${origen})`, motivo: '' };
  }
  // null < 1.4 da true en JavaScript: una RUWE vacía no pasa por buena.
  const soloRuwe = fallos.length === 0 && !(ruwe !== null && ruwe < RUWE_MAX);
  if (fallos.length === 0 && !soloRuwe) return { plx, err, fuente: 'gaia_source DR4', motivo: '' };
  // Con RUWE alta, una solución orbital de DR4 ya modela la binaria y da su propia paralaje.
  const orbital = orbitas.find(o => ORBITA_ASTROMETRICA.test(o.solution_type ?? '') && num(o.parallax) > 0 && num(o.parallax) / num(o.parallax_error) > SNR_MIN);
  if (orbital && !(G === null || G < G_MIN)) {
    return { plx: num(orbital.parallax), err: num(orbital.parallax_error), fuente: `nss_two_body_orbit DR4 (${orbital.solution_type})`, motivo: '' };
  }
  if (soloRuwe) fallos.push(ruwe === null ? `sin RUWE (astrometría de ${origen || 'origen sin dato'})` : `RUWE ${ruwe} ≥ ${RUWE_MAX}`);
  return { plx: null, motivo: fallos.join('; ') };
}

const agrupar = (filas, clave) => {
  const m = new Map();
  for (const f of filas) {
    const k = f[clave];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(f);
  }
  return m;
};

// Una tabla de estrellas no simples junto con su tabla suplementaria (*_supp), que trae las soluciones que faltaban
// en la principal.
const conSupp = (dir, tabla) => [...leerCsv(path.join(dir, `${tabla}.csv`)), ...leerCsv(path.join(dir, `${tabla}_supp.csv`))];

export function cargarDr4(dir) {
  const vecinos = leerCsv(path.join(dir, 'dr3_neighbourhood.csv'));
  return {
    vecinos: indexarVecinos(vecinos),
    // null si no se bajó (no está en la copia de archivos de ESA): no es lo mismo que un HIP sin fuente en DR4.
    hip: fs.existsSync(path.join(dir, 'hipparcos2_best_neighbour.csv')) ? leerCsv(path.join(dir, 'hipparcos2_best_neighbour.csv')) : null,
    orbitas: agrupar(conSupp(dir, 'nss_two_body_orbit'), 'source_id'),
    aceleraciones: agrupar(conSupp(dir, 'nss_acceleration_astro'), 'source_id'),
    pares: conSupp(dir, 'nss_resolved_pair'),
    masas: agrupar(conSupp(dir, 'nss_masses'), 'source_id'),
    hay: vecinos.length > 0,
  };
}

function fuenteDr4(dr3, hip, dr4) {
  let c = contraparte(dr3, dr4.vecinos);
  if (!c.fila && hip && (!dr3 || c.estado === 'sin vecino en DR4')) {
    const h = contraparteHip(hip, dr4.hip);
    if (h.fila) c = h;
    else c = { fila: null, estado: `${c.estado}; ${h.estado}` };
  }
  return c;
}

// ------------------------------------------------------------------ distancias

export function revisarDistancia(f, dr4) {
  // El Gaia del registro de hoy manda; si ya no tiene, el de la lista de entonces.
  const dr3 = f.gaia_dr3_registro || f.gaia_dr3_lista;
  const c = fuenteDr4(dr3, f.hip, dr4);
  const g = c.fila;
  const p = paralajeDr4(g, g ? dr4.orbitas.get(g.source_id) ?? [] : [], g ? dr4.aceleraciones?.get(g.source_id) ?? [] : []);
  const dHoshi = num(f.d_hoshi), dDr3 = num(f.d_gaia_dr3);
  const dDr4 = p.plx ? 1000 / p.plx : null;
  let veredicto;
  if (!g) veredicto = 'sin contraparte en DR4';
  else if (!dDr4) veredicto = 'DR4 sin paralaje útil';
  else if (Math.abs(dHoshi - dDr4) / dDr4 <= DISCREPANCIA) veredicto = 'DR4 confirma la distancia de Hoshi';
  else veredicto = 'DR4 propone cambiar la distancia';
  return {
    hsb: f.hsb, nombre: f.nombre, gaia_dr3: dr3, gaia_dr3_de: f.gaia_dr3_registro ? 'registro HSB' : 'solo la lista (el registro ya no lo enlaza)',
    gaia_dr4: g?.source_id, contraparte: c.estado,
    paralaje_dr4: red(p.plx), error_dr4: red(p.err), ruwe_dr4: g?.ruwe, g_dr4: g?.phot_g_mean_mag,
    origen_astrometria: g?.astrometry_origin, sesgo_tentativo: g?.tentative_parallax_bias, fuente_paralaje: p.fuente,
    d_hoshi: dHoshi, fuente_d: f.fuente_d, d_gaia_dr3: dDr3, d_dr4: red(dDr4, 5),
    cambio_vs_hoshi: dDr4 ? red((dDr4 - dHoshi) / dHoshi, 3) : '', cambio_vs_dr3: dDr4 && dDr3 ? red((dDr4 - dDr3) / dDr3, 3) : '',
    veredicto, motivo: p.motivo,
  };
}

// ------------------------------------------------------------------ binarias

// Separación (mas) y ángulo de posición previstos por la órbita de ORB6 en la época de DR4.
export function prevision(f) {
  const a = num(f.a_ua), aSeg = num(f.a_arcsec);
  if (!(a > 0 && aSeg > 0)) return null;
  const el = { p: num(f.p_dias), t: num(f.t_mjd), e: num(f.e), a, i: num(f.i), node: num(f.node), w: num(f.w) };
  if (Object.values(el).some(v => v === null || Number.isNaN(v))) return null;
  const { theta, rho } = apparentPosition(el, EPOCA_DR4_MJD);
  return { sep: rho * aSeg / a * 1000, pa: theta };
}

const difAngulo = (x, y) => Math.abs((((x - y) % 360) + 540) % 360 - 180);

// Par resuelto de DR4 que corresponde a la órbita: { fila, invertido } o null.
export function parResuelto(pares, primaria, companera, prev) {
  const candidatos = pares.filter(p => [p.source_id, p.source_id_secondary].includes(primaria));
  for (const p of candidatos) {
    if (companera && [p.source_id, p.source_id_secondary].includes(companera)) {
      return { fila: p, invertido: p.source_id === companera, como: 'por Gaia de la compañera' };
    }
  }
  if (!prev) return null;
  for (const p of candidatos) {
    const sep = num(p.separation), pa = num(p.position_angle);
    if (!(sep > 0) || pa === null) continue;
    if (Math.abs(sep - prev.sep) > Math.max(TOL_SEP_REL * prev.sep, TOL_SEP_MIN_MAS)) continue;
    // Gaia llama primaria a la que quiera: si nuestra primaria es su secundaria, el ángulo va girado 180°.
    const invertido = p.source_id_secondary === primaria;
    const paNuestro = invertido ? (pa + 180) % 360 : pa;
    if (difAngulo(paNuestro, prev.pa) <= TOL_PA) return { fila: p, invertido, como: 'por separación y ángulo previstos' };
  }
  return null;
}

// Pareja que DR4 separa donde DR3 veía una sola fuente: { fila, companera, como } o null.
export function parejaSeparada(dr3, dr4, prev) {
  const vecinos = dr4.vecinos.get(String(dr3)) ?? [];
  if (vecinos.length < 2) return null;
  const porId = new Map(vecinos.map(v => [v.source_id, v]));
  const pares = dr4.pares.filter(p => porId.has(p.source_id) && porId.has(p.source_id_secondary));
  const brillo = v => num(v.phot_g_mean_mag) ?? Infinity;
  const candidatos = [];
  for (const p of pares) {
    const [a, b] = [porId.get(p.source_id), porId.get(p.source_id_secondary)];
    const [fila, companera] = brillo(a) <= brillo(b) ? [a, b] : [b, a];
    if (!prev) candidatos.push({ fila, companera, como: 'único par resuelto entre los vecinos' });
    else if (parResuelto([p], fila.source_id, '', prev)) candidatos.push({ fila, companera, como: 'por separación y ángulo previstos' });
  }
  if (candidatos.length !== 1 || (!prev && pares.length !== 1)) return null;
  return candidatos[0];
}

// q = M2/(M1+M2) de un par con aceleración, o { motivo } si no se puede usar.
export function fraccionDePar(p, invertido) {
  if (!/^ResolvedPair(Acceleration|Jerk)$/.test(p.solution_type ?? '')) return { motivo: `${p.solution_type}: sin aceleración` };
  const f = num(p.fractional_mass_from_acceleration);
  const b = banderas(p.physical_flags);
  const motivos = [];
  if (!(f > 0 && f < 1)) motivos.push(`fracción ${p.fractional_mass_from_acceleration || 'vacía'}`);
  if (b.length < 4) motivos.push('physical_flags ilegible');
  else {
    if (b[RANURAS_PAR.STOCHA]) motivos.push('STOCHA');
    if (b[RANURAS_PAR.EFF]) motivos.push('EFF');
    if (b[RANURAS_PAR.EXTRQ]) motivos.push('EXTRQ');
    if (!b[RANURAS_PAR.CURV]) motivos.push('sin CURV');
  }
  if (motivos.length) return { motivo: motivos.join(', ') };
  return { q: invertido ? 1 - f : f };
}

const periodoCalza = (pNss, pOrb6) => pNss > 0 && pOrb6 > 0 && Math.abs(pNss - pOrb6) / pOrb6 <= PERIODO_TOL;

export function revisarBinaria(f, dr4) {
  const notas = [];
  const prev = prevision(f);
  let cp = fuenteDr4(f.primaria_gaia_dr3, f.primaria_hip, dr4);
  let cc = f.companera_gaia_dr3 ? contraparte(f.companera_gaia_dr3, dr4.vecinos) : { fila: null, estado: '' };
  if (!cp.fila && f.primaria_gaia_dr3) {
    const s = parejaSeparada(f.primaria_gaia_dr3, dr4, prev);
    if (s) {
      cp = { fila: s.fila, estado: `pareja separada en DR4 (${s.como})` };
      if (!cc.fila) cc = { fila: s.companera, estado: 'pareja separada en DR4' };
    }
  }
  const prim = cp.fila?.source_id ?? '', comp = cc.fila?.source_id ?? '';
  const orbitasPrim = prim ? dr4.orbitas.get(prim) ?? [] : [];
  const par = prim ? parResuelto(dr4.pares, prim, comp, prev) : null;

  // Paralaje del sistema: la de la primaria; si no sirve, la común del par resuelto.
  let p = paralajeDr4(cp.fila, orbitasPrim, prim ? dr4.aceleraciones?.get(prim) ?? [] : []);
  if (!p.plx && par && num(par.fila.parallax) / num(par.fila.parallax_error) > SNR_MIN) {
    p = { plx: num(par.fila.parallax), err: num(par.fila.parallax_error), fuente: `nss_resolved_pair DR4 (${par.fila.solution_type})`, motivo: '' };
  }
  const pAnios = num(f.p_dias) / 365.25, aSeg = num(f.a_arcsec);
  const masaDr4 = p.plx && aSeg > 0 && pAnios > 0 ? (aSeg * 1000 / p.plx) ** 3 / pAnios ** 2 : null;
  const masaTotal = masaDr4 ?? num(f.masa_total);

  let q = null, fuenteQ = '';
  if (par) {
    const r = fraccionDePar(par.fila, par.invertido);
    if (r.q !== undefined) { q = r.q; fuenteQ = `nss_resolved_pair ${par.fila.solution_type} (${par.como})`; }
    else notas.push(`par resuelto sin reparto: ${r.motivo}`);
  }
  // Órbitas y masas NSS de la primaria y de la compañera.
  const nss = [prim, comp].filter(Boolean).flatMap(id => (dr4.orbitas.get(id) ?? []).map(o => ({ ...o, deCompanera: id === comp })));
  const calzan = nss.filter(o => periodoCalza(num(o.period), num(f.p_dias)));
  for (const o of nss.filter(o => !calzan.includes(o))) {
    notas.push(`órbita NSS ${o.solution_type} de ${red(num(o.period), 3)} d en la ${o.deCompanera ? 'compañera' : 'primaria'}: subsistema interior`);
  }
  if (q === null && calzan.length) {
    const ids = [prim, comp].filter(Boolean);
    const masas = ids.flatMap(id => (dr4.masas.get(id) ?? []).map(m => ({ ...m, deCompanera: id === comp })))
      .filter(m => !m.m1_ref && num(m.m1) > 0 && num(m.m2) > 0);
    const o = calzan[0];
    if (masas.length) {
      const m = masas[0], m1 = num(m.m1), m2 = num(m.m2);
      q = m.deCompanera ? m1 / (m1 + m2) : m2 / (m1 + m2);
      fuenteQ = `nss_masses ${m.combination_method}`;
    } else if (num(o.mass_ratio) > 0) {
      const r = num(o.mass_ratio);
      q = o.deCompanera ? 1 / (1 + r) : r / (1 + r);
      fuenteQ = `nss_two_body_orbit ${o.solution_type} mass_ratio`;
    } else notas.push(`órbita NSS ${o.solution_type} calza en período, sin masas medidas`);
  }
  if (masaDr4 && num(f.masa_total) && Math.abs(masaDr4 - num(f.masa_total)) / num(f.masa_total) > 0.3) {
    notas.push(`masa total cambia más de 30 % (${f.masa_total} → ${red(masaDr4, 3)})`);
  }
  if (par && num(par.fila.total_mass_from_separation_au)) notas.push(`masa total del par según DR4 ${red(num(par.fila.total_mass_from_separation_au), 3)}`);

  let veredicto;
  if (!prim) veredicto = 'sin contraparte en DR4';
  else if (q !== null) veredicto = 'DR4 permite repartir las masas';
  else if (masaDr4) veredicto = 'DR4 solo actualiza la masa total';
  else veredicto = 'DR4 sin datos útiles para esta órbita';
  return {
    sistema_hsb: f.sistema_hsb, wds: f.wds, par: f.par, componente: f.componente,
    primaria_gaia_dr3: f.primaria_gaia_dr3, primaria_dr4: prim, contraparte: cp.estado, companera_dr4: comp,
    paralaje_dr4: red(p.plx), fuente_paralaje: p.fuente ?? '', motivo_paralaje: p.motivo ?? '',
    d_hoshi: f.d_hoshi, d_dr4: p.plx ? red(1000 / p.plx, 5) : '', masa_total_hoshi: f.masa_total, masa_total_dr4: red(masaDr4, 3),
    par_resuelto: par?.fila.solution_type ?? '', sep_dr4_mas: par?.fila.separation ?? '', sep_prevista_mas: prev ? red(prev.sep, 3) : '',
    q: red(q, 3), fuente_q: fuenteQ,
    m1_propuesta: q !== null && masaTotal ? red(masaTotal * (1 - q), 3) : '', m2_propuesta: q !== null && masaTotal ? red(masaTotal * q, 3) : '',
    veredicto, notas: notas.join(' | '),
  };
}

export const COLUMNAS_REV_DIST = ['hsb', 'nombre', 'gaia_dr3', 'gaia_dr3_de', 'gaia_dr4', 'contraparte', 'paralaje_dr4', 'error_dr4', 'ruwe_dr4',
  'g_dr4', 'origen_astrometria', 'sesgo_tentativo', 'fuente_paralaje', 'd_hoshi', 'fuente_d', 'd_gaia_dr3', 'd_dr4',
  'cambio_vs_hoshi', 'cambio_vs_dr3', 'veredicto', 'motivo'];
export const COLUMNAS_REV_BIN = ['sistema_hsb', 'wds', 'par', 'componente', 'primaria_gaia_dr3', 'primaria_dr4', 'contraparte',
  'companera_dr4', 'paralaje_dr4', 'fuente_paralaje', 'motivo_paralaje', 'd_hoshi', 'd_dr4', 'masa_total_hoshi', 'masa_total_dr4',
  'par_resuelto', 'sep_dr4_mas', 'sep_prevista_mas', 'q', 'fuente_q', 'm1_propuesta', 'm2_propuesta', 'veredicto', 'notas'];

const contar = (filas, col) => [...filas.reduce((m, f) => m.set(f[col], (m.get(f[col]) ?? 0) + 1), new Map())]
  .sort((a, b) => b[1] - a[1]).map(([k, n]) => `  ${n}\t${k}`).join('\n');

// Completa la lista de binarias con los elementos de la órbita (t, i, node, w) desde star_systems.json.
export function conElementos(filas, sistemas) {
  return filas.map(f => {
    const c = sistemas[f.sistema_hsb]?.comps.find(x => x.k === 'o' && x.n === f.componente && x.pair === f.par);
    return c ? { ...f, t_mjd: c.t, i: c.i, node: c.node, w: c.w } : f;
  });
}

export function cruzar({ crudo, salida, sistemas }) {
  const dr4 = cargarDr4(crudo);
  if (!dr4.hay) throw new Error(`No hay ${path.join(crudo, 'dr3_neighbourhood.csv')}: correr antes descargar_dr4.py descargar`);
  const distancias = leerCsv(LISTA_DISTANCIAS).map(f => revisarDistancia(f, dr4));
  const binarias = conElementos(leerCsv(LISTA_BINARIAS), sistemas).map(f => revisarBinaria(f, dr4));
  fs.mkdirSync(salida, { recursive: true });
  fs.writeFileSync(path.join(salida, 'revision_distancias.csv'), aCsv(COLUMNAS_REV_DIST, distancias));
  fs.writeFileSync(path.join(salida, 'revision_binarias.csv'), aCsv(COLUMNAS_REV_BIN, binarias));
  return { distancias, binarias };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (nombre, defecto) => {
    const i = process.argv.indexOf(nombre);
    return i > 0 ? process.argv[i + 1] : defecto;
  };
  const crudo = arg('--crudo', './data/raw/gaia_dr4'), salida = arg('--salida', DIR_DR4);
  const sistemas = JSON.parse(fs.readFileSync('./data/processed/star_systems.json', 'utf8'));
  const { distancias, binarias } = cruzar({ crudo, salida, sistemas });
  console.log(`Distancias (${distancias.length}) → ${path.join(salida, 'revision_distancias.csv')}\n${contar(distancias, 'veredicto')}`);
  console.log(`Binarias (${binarias.length}) → ${path.join(salida, 'revision_binarias.csv')}\n${contar(binarias, 'veredicto')}`);
}
