// scripts/catalog/revision_registro_dr4.js
// Qué aportaría Gaia DR4 a todo el catálogo HSB, estrella por estrella. No cambia el catálogo: son propuestas para
// decidir (pendiente G-01, ampliado al registro completo el 2/12/2026).
//
// Lee lo que bajan los pasos `registro`, `variables` y `brillantes` de descargar_dr4.py y escribe en data/catalog/dr4:
//  - revision_registro.csv.gz: una fila por estrella del catálogo con Gaia DR3 en el registro HSB.
//  - resumen_registro.json: los recuentos.
//
// Distancia con la misma regla que fusion.js (D-014): 1/paralaje con error ≤ 10 %, G ≥ 4 y astrometría no marcada
// como poco fiable; con RUWE ≥ 1,4 se anota, porque en fusion.js esa paralaje cede si Hipparcos o CNS5 no calzan.
// Igual con la RUWE vacía de DR4 cuando la astrometría no sale de una solución orbital (ver cruce_dr4.js).
// Las estrellas con gaia_revisar en el registro no se miran (fusion.js tampoco usa ese Gaia).
// Variabilidad: la clase de DR4 y, si la tabla de su tipo la trae, el período y la amplitud en G.
// Binarias: tipos de solución de las tablas de estrellas no simples (con las suplementarias) y si la órbita trae la
// geometría completa (período, excentricidad, inclinación, nodo, periastro y semieje). También, si están bajadas:
// sistemas con dos órbitas (triples), estrellas tironeadas por una compañera que no se ve (aceleración), velocidad
// radial con tendencia, movimiento por variabilidad (VIM) y pares ópticos: dos fuentes que se ven juntas por
// casualidad. Un par óptico cuya separación calza ±10 % con la de una compañera WDS que Hoshi dibuja se anota.
// Las ~50 estrellas más brillantes (bright_source_astrometry) se buscan en Hoshi por posición.
//
// Uso: node scripts/catalog/revision_registro_dr4.js [--crudo data/raw/gaia_dr4] [--salida data/catalog/dr4]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parse } from 'csv-parse/sync';
import { aCsv, DIR_DR4 } from './dr4_listas.js';
import { contraparte, indexarVecinos, verdadero, leerCsv, ORIGEN_ORBITAL } from './cruce_dr4.js';
import { ERROR_PARALAJE_MAX, G_SATURA, RUWE_MAX } from './fusion.js';

const REGISTRO = './data/catalog/hsb_registro.csv';
const FUENTES = './data/catalog/hsb_fuentes.csv.gz';
const GAIA_DR3 = './data/raw/gaia/gaia_dr3_registro.csv.gz';
const SISTEMAS = './data/processed/star_systems.json';
const ESTRELLAS = './data/processed/stars_15pc.json';
const FUENTE_GAIA = 'Gaia DR3';
// Brillo aparente máximo para buscar una de las estrellas más brillantes en Hoshi, y distancia máxima en el cielo.
// Varias de esas estrellas vienen en DR4 sin movimiento propio (solo posición en 2017,5): no se pueden llevar a J2000
// y en 17,5 años algunas se movieron hasta ~40″ (Arturo), así que se busca más lejos y gana la más brillante.
const V_BRILLANTE = 4.5, SEP_BRILLANTE_ARCSEC = 5, SEP_SIN_MOVIMIENTO_ARCSEC = 90;

const num = v => (v === undefined || v === null || v === '' ? null : Number(v));
export const SIN_ASTROMETRIA = 'sin astrometría de DR4 en esta descarga';
const red = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(v) ? '' : +v.toPrecision(d));
const leerGz = ruta => (fs.existsSync(ruta) ? parse(zlib.gunzipSync(fs.readFileSync(ruta)).toString('utf8'), { columns: true, skip_empty_lines: true }) : []);
const conSupp = (dir, tabla) => [...leerCsv(path.join(dir, `${tabla}.csv`)), ...leerCsv(path.join(dir, `${tabla}_supp.csv`))];
const agrupar = (filas, clave) => {
  const m = new Map();
  for (const f of filas) {
    if (!m.has(f[clave])) m.set(f[clave], []);
    m.get(f[clave]).push(f);
  }
  return m;
};

export const COLUMNAS_REV_REG = ['hsb', 'nombre', 'gaia_dr3', 'gaia_dr4', 'contraparte', 'd_hoshi', 'fuente_d',
  'plx_dr3', 'err_rel_dr3', 'plx_dr4', 'err_rel_dr4', 'ruwe_dr4', 'g_dr4', 'bp_rp_dr4', 'd_dr4', 'cambio_d',
  'veredicto_d', 'motivo', 'rv_dr4', 'rv_error_dr4', 'vbroad_dr4', 'clase_variable', 'tabla_variable', 'periodo_dias',
  'amplitud_g', 'nss_tipos', 'nss_periodo_dias', 'nss_geometria', 'orbita_en_hoshi', 'en_sistema_hoshi', 'par_resuelto',
  'masas_dinamicas', 'nss_triple', 'nss_triple_periodos_dias', 'nss_aceleracion', 'nss_tendencia_vr', 'nss_vim',
  'par_optico_sep_mas', 'wds_optico'];

// ------------------------------------------------------------------ distancia

// { plx, err, util, motivo } de una fila de gaia_source de DR4 con la regla de fusion.js.
export function paralajeUtil(g) {
  if (!g) return { util: false, motivo: 'sin contraparte' };
  const plx = num(g.parallax), err = num(g.parallax_error), G = num(g.phot_g_mean_mag), ruwe = num(g.ruwe);
  const fallos = [];
  if (!(plx > 0 && err > 0)) fallos.push('sin paralaje');
  else if (err / plx > ERROR_PARALAJE_MAX) fallos.push(`error ${(100 * err / plx).toFixed(0)} % > ${100 * ERROR_PARALAJE_MAX} %`);
  if (G === null || G < G_SATURA) fallos.push(`G ${G ?? 'sin dato'} < ${G_SATURA}`);
  if (verdadero(g.unreliable_astrometry)) fallos.push('astrometría marcada poco fiable');
  if (fallos.length) return { plx, err, util: false, motivo: fallos.join('; ') };
  const origen = g.astrometry_origin || '';
  if (ruwe === null && !ORIGEN_ORBITAL.has(origen)) {
    return { plx, err, util: true, motivo: `sin RUWE (astrometría de ${origen || 'origen sin dato'}): cede si Hipparcos o CNS5 no calzan` };
  }
  return { plx, err, util: true, motivo: ruwe >= RUWE_MAX ? `RUWE ${ruwe} ≥ ${RUWE_MAX}: cede si Hipparcos o CNS5 no calzan` : '' };
}

// Veredicto de distancia para una estrella con distancia de Hoshi `dHoshi` que viene de `fuente`.
export function veredictoDistancia(dHoshi, fuente, p) {
  if (!p.util) return 'DR4 sin paralaje útil';
  const cambio = Math.abs(1000 / p.plx - dHoshi) / dHoshi;
  if (fuente !== FUENTE_GAIA) return `DR4 da distancia de Gaia (hoy: ${fuente})`;
  if (cambio < 0.01) return 'DR4 confirma (cambio < 1 %)';
  if (cambio < 0.05) return 'DR4 ajusta 1–5 %';
  if (cambio <= 0.1) return 'DR4 ajusta 5–10 %';
  return 'DR4 cambia más de 10 %';
}

// ------------------------------------------------------------------ variabilidad

// Período (días) y amplitud en G según la tabla de variabilidad. Las frecuencias de DR4 vienen en 1/día.
// En las de período largo (LPV) frecuencia y amplitud son listas, una por término de la serie de Fourier: vale el
// primero, y su amplitud (la mitad de pico a pico) se duplica para compararla con las demás.
const primero = v => {
  const t = String(v ?? '').trim();
  if (!/^[[{]/.test(t)) return num(v);
  try {
    const lista = JSON.parse(t.replace(/^\{/, '[').replace(/\}$/, ']'));
    return Array.isArray(lista) ? num(lista[0]) : null;
  } catch {
    return null;
  }
};
const PERIODOS = {
  vari_cepheid: f => ({ periodo: num(f.pf) ?? num(f.p1_o), amplitud: num(f.peak_to_peak_g) }),
  vari_rrlyrae: f => ({ periodo: num(f.pf) ?? num(f.p1_o), amplitud: num(f.peak_to_peak_g) }),
  vari_eclipsing_binary: f => ({ periodo: num(f.frequency) > 0 ? 1 / num(f.frequency) : null, amplitud: num(f.derived_primary_ecl_depth) }),
  vari_long_period_variable: f => {
    const fr = primero(f.model_phot_frequency), a = primero(f.model_g_amplitude);
    return { periodo: fr > 0 ? 1 / fr : null, amplitud: a === null ? null : 2 * a };
  },
  vari_rotation_modulation: f => ({ periodo: num(f.best_rotation_period), amplitud: num(f.max_fit_amplitude) }),
  vari_planetary_transit: f => ({ periodo: num(f.transit_period), amplitud: num(f.transit_depth) }),
  vari_compact_companion: f => ({ periodo: num(f.period), amplitud: null }),
  vari_flaring_star: () => ({ periodo: null, amplitud: null }),
};
export const TABLAS_VARIABLES = Object.keys(PERIODOS);

// Clase (la del clasificador más seguro, o la de gaia_source) y, de la primera tabla de variabilidad que traiga la
// fuente, período y amplitud.
export function variabilidad(id, g, vari) {
  const clases = (vari.clases.get(id) ?? []).slice().sort((a, b) => num(b.classifier_best_class_prob) - num(a.classifier_best_class_prob));
  const marcada = String(g?.phot_variable_flag ?? '').toUpperCase() === 'VARIABLE';
  const clase = clases[0]?.classifier_best_class_name || g?.phot_variable_best_class || '';
  for (const t of TABLAS_VARIABLES) {
    const f = vari.tablas[t]?.get(id)?.[0];
    if (f) {
      const { periodo, amplitud } = PERIODOS[t](f);
      return { clase: clase || t.replace('vari_', ''), tabla: t, periodo, amplitud };
    }
  }
  return { clase: clase || (marcada ? 'sin clase' : ''), tabla: '', periodo: null, amplitud: null };
}

// ------------------------------------------------------------------ binarias

const GEOMETRIA = ['period', 'eccentricity', 'inclination', 'pos_ascending_node', 'arg_periastron', 'semi_major_axis'];
const tipos = filas => [...new Set(filas.map(f => f.solution_type).filter(Boolean))].join(';');
// Pares (resueltos u ópticos) por cualquiera de las dos fuentes.
export const porAmbas = filas => {
  const m = new Map();
  for (const f of filas) {
    for (const id of new Set([f.source_id, f.source_id_secondary])) {
      if (!id) continue;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push(f);
    }
  }
  return m;
};
const deAmbas = (pares, id) => (pares instanceof Map ? pares.get(id) ?? [] : (pares ?? []).filter(p => p.source_id === id || p.source_id_secondary === id));

export function binaria(id, nss) {
  const orbitas = nss.orbitas.get(id) ?? [];
  const completa = orbitas.find(o => GEOMETRIA.every(c => num(o[c]) !== null));
  const pares = deAmbas(nss.pares, id);
  const masas = (nss.masas.get(id) ?? []).filter(m => !m.m1_ref && num(m.m1) !== null && num(m.m2) !== null);
  const triples = nss.triples?.get(id) ?? [];
  const opticos = deAmbas(nss.opticos, id);
  return {
    nss_tipos: tipos(orbitas),
    nss_periodo_dias: red(num((completa ?? orbitas[0])?.period), 6),
    nss_geometria: orbitas.length ? (completa ? 'completa' : 'parcial') : '',
    par_resuelto: tipos(pares),
    masas_dinamicas: masas.length ? `m1 ${masas[0].m1}, m2 ${masas[0].m2}` : '',
    nss_triple: tipos(triples),
    nss_triple_periodos_dias: triples.length ? [triples[0].period, triples[0].period2].map(v => red(num(v), 6)).filter(v => v !== '').join('; ') : '',
    nss_aceleracion: tipos(nss.aceleraciones?.get(id) ?? []),
    nss_tendencia_vr: tipos(nss.tendencias?.get(id) ?? []),
    nss_vim: tipos(nss.vim?.get(id) ?? []),
    par_optico_sep_mas: opticos.map(o => red(num(o.separation), 5)).filter(v => v !== '').join(';'),
  };
}

// Compañeras WDS de un sistema de Hoshi (dibujadas por separación y ángulo) con la separación de un par óptico de
// DR4 (±10 %): DR4 dice que esas dos estrellas solo se ven juntas.
export const OPTICO_CALZA = 0.1;
export function wdsOptico(sistema, separacionesMas) {
  if (!sistema || !separacionesMas.length) return '';
  return sistema.comps.filter(c => c.k === 'w' && num(c.rho) > 0
    && separacionesMas.some(s => Math.abs(s - num(c.rho)) / num(c.rho) <= OPTICO_CALZA))
    .map(c => `${c.n}${c.pair ? ` (${c.pair})` : ''}`).join(';');
}

// ------------------------------------------------------------------ las más brillantes

const aRadec = s => {
  const r = Math.hypot(s.x, s.y, s.z);
  return { ra: ((Math.atan2(s.y, s.x) * 180 / Math.PI) + 360) % 360, dec: Math.asin(s.z / r) * 180 / Math.PI };
};
const sepArcsec = (a, b) => {
  const k = Math.PI / 180;
  const c = Math.sin(a.dec * k) * Math.sin(b.dec * k) + Math.cos(a.dec * k) * Math.cos(b.dec * k) * Math.cos((a.ra - b.ra) * k);
  return Math.acos(Math.min(1, Math.max(-1, c))) / k * 3600;
};

// Cada fila de bright_source_astrometry con la estrella de Hoshi a menos de 5″ (su posición llevada a J2000).
export function brillantesEnHoshi(brillantes, estrellas, fuentes) {
  const candidatas = estrellas.filter(s => s.d > 0 && Number.isFinite(s.m))
    .map(s => ({ s, pos: aRadec(s), v: s.m + 5 * Math.log10(s.d / 10) })).filter(c => c.v < V_BRILLANTE);
  return brillantes.map(b => {
    const epoca = num(b.ref_epoch) ?? 2017.5, dec = num(b.dec), anos = 2000 - epoca;
    const conMovimiento = num(b.pmra) !== null && num(b.pmdec) !== null;
    const j2000 = { ra: num(b.ra) + (num(b.pmra) ?? 0) * anos / 3.6e6 / Math.cos(dec * Math.PI / 180), dec: dec + (num(b.pmdec) ?? 0) * anos / 3.6e6 };
    const radio = conMovimiento ? SEP_BRILLANTE_ARCSEC : SEP_SIN_MOVIMIENTO_ARCSEC;
    let mejor = null;
    for (const c of candidatas) {
      const sep = sepArcsec(j2000, c.pos);
      if (sep > radio) continue;
      if (!mejor || (conMovimiento ? sep < mejor.sep : c.v < mejor.v)) mejor = { ...c, sep };
    }
    const plx = num(b.parallax), err = num(b.parallax_error);
    const f = mejor ? fuentes.get(String(mejor.s.i)) : null;
    const dDr4 = plx > 0 ? 1000 / plx : null;
    return {
      source_id: b.source_id, hsb: mejor?.s.i ?? '', nombre: mejor?.s.n ?? '', sep_arcsec: red(mejor?.sep, 2),
      plx_dr4: plx, err_rel_dr4: plx > 0 && err > 0 ? red(err / plx, 2) : '', d_dr4: red(dDr4, 4),
      d_hoshi: mejor ? red(mejor.s.d, 5) : '', fuente_d: f?.fuente_d ?? '',
      cambio_d: dDr4 && mejor ? red((dDr4 - mejor.s.d) / mejor.s.d, 2) : '',
      util: plx > 0 && err > 0 && err / plx <= ERROR_PARALAJE_MAX,
    };
  });
}

// ------------------------------------------------------------------ resumen

const contar = (filas, f) => {
  const c = {};
  for (const x of filas) {
    const k = f(x);
    if (k) c[k] = (c[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(c).sort((a, b) => b[1] - a[1]));
};
const mediana = v => {
  const s = v.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

export function resumir(filas, brillantes) {
  const conDr4 = filas.filter(f => f.gaia_dr4);
  const ambas = conDr4.filter(f => num(f.err_rel_dr3) && num(f.err_rel_dr4));
  return {
    estrellas_con_gaia_dr3: filas.length,
    contraparte: contar(filas, f => f.contraparte),
    distancia: contar(filas, f => f.veredicto_d),
    distancia_por_fuente_hoy: contar(filas.filter(f => /^DR4 da distancia/.test(f.veredicto_d)), f => f.fuente_d),
    error_relativo_mediano: { dr3: red(mediana(ambas.map(f => num(f.err_rel_dr3))), 3), dr4: red(mediana(ambas.map(f => num(f.err_rel_dr4))), 3), estrellas: ambas.length },
    ruwe_alta_dr4: conDr4.filter(f => num(f.ruwe_dr4) >= RUWE_MAX).length,
    con_velocidad_radial_dr4: conDr4.filter(f => f.rv_dr4 !== '' && f.rv_dr4 !== undefined).length,
    con_ensanchamiento_dr4: conDr4.filter(f => f.vbroad_dr4 !== '' && f.vbroad_dr4 !== undefined).length,
    variables: contar(filas, f => f.clase_variable),
    variables_con_periodo: contar(filas.filter(f => f.periodo_dias !== ''), f => f.tabla_variable),
    binarias_nss: {
      con_orbita: filas.filter(f => f.nss_tipos).length,
      por_tipo: contar(filas.flatMap(f => (f.nss_tipos ? f.nss_tipos.split(';') : []).map(t => ({ t }))), x => x.t),
      geometria_completa: filas.filter(f => f.nss_geometria === 'completa').length,
      geometria_completa_sin_orbita_en_hoshi: filas.filter(f => f.nss_geometria === 'completa' && f.orbita_en_hoshi !== 'sí').length,
      en_par_resuelto: filas.filter(f => f.par_resuelto).length,
      con_masas_dinamicas: filas.filter(f => f.masas_dinamicas).length,
      triples: filas.filter(f => f.nss_triple).length,
      triples_por_tipo: contar(filas.flatMap(f => (f.nss_triple ? f.nss_triple.split(';') : []).map(t => ({ t }))), x => x.t),
      con_aceleracion: filas.filter(f => f.nss_aceleracion).length,
      aceleracion_por_tipo: contar(filas.flatMap(f => (f.nss_aceleracion ? f.nss_aceleracion.split(';') : []).map(t => ({ t }))), x => x.t),
      con_tendencia_vr: filas.filter(f => f.nss_tendencia_vr).length,
      con_vim: filas.filter(f => f.nss_vim).length,
      en_par_optico: filas.filter(f => f.par_optico_sep_mas).length,
      wds_optico: filas.filter(f => f.wds_optico).map(f => `${f.nombre || `HSB ${f.hsb}`}: ${f.wds_optico}`),
      // Estrellas que Hoshi muestra solas y que DR4 ve dobles (órbita, triple, par resuelto, aceleración o tendencia).
      dobles_que_hoshi_muestra_solas: filas.filter(f => !f.en_sistema_hoshi
        && (f.nss_tipos || f.nss_triple || f.par_resuelto || f.nss_aceleracion || f.nss_tendencia_vr)).length,
    },
    brillantes: brillantes ?? [],
  };
}

// ------------------------------------------------------------------ todo junto

export function cargarRegistroDr4(crudo) {
  const dir = path.join(crudo, 'registro');
  const vecinos = leerGz(path.join(dir, 'dr3_neighbourhood.csv.gz'));
  const tablas = {};
  for (const t of TABLAS_VARIABLES) tablas[t] = agrupar(leerCsv(path.join(dir, `${t}.csv`)), 'source_id');
  return {
    hay: vecinos.length > 0,
    // La copia del CDN (extraer_dr4_cdn.js registro) trae los vecinos sin las columnas de gaia_source.
    conAstrometria: vecinos.length > 0 && 'parallax' in vecinos[0],
    vecinos: indexarVecinos(vecinos),
    nss: {
      orbitas: agrupar(conSupp(dir, 'nss_two_body_orbit'), 'source_id'),
      pares: porAmbas(conSupp(dir, 'nss_resolved_pair')),
      masas: agrupar(conSupp(dir, 'nss_masses'), 'source_id'),
      triples: agrupar(conSupp(dir, 'nss_multiple_orbits'), 'source_id'),
      aceleraciones: agrupar(conSupp(dir, 'nss_acceleration_astro'), 'source_id'),
      tendencias: agrupar(leerCsv(path.join(dir, 'nss_non_linear_spectro.csv')), 'source_id'),
      vim: agrupar(leerCsv(path.join(dir, 'nss_vim_fl.csv')), 'source_id'),
      opticos: porAmbas(leerCsv(path.join(dir, 'optical_pair.csv'))),
    },
    vari: { clases: agrupar(leerCsv(path.join(dir, 'vari_classifier_result.csv')), 'source_id'), tablas },
    // La de TAP (paso brillantes) o, si no está, la copia entera del CDN de ESA (descargar_dr4_cdn.js).
    brillantes: fs.existsSync(path.join(crudo, 'bright_source_astrometry.csv'))
      ? leerCsv(path.join(crudo, 'bright_source_astrometry.csv')) : leerGz(path.join(crudo, 'cdn', 'bright_source_astrometry.csv.gz')),
  };
}

// Raíces de sistema con al menos una órbita dibujada (k = 'o').
const conOrbita = sistemas => new Set(Object.entries(sistemas).filter(([, s]) => s.comps.some(c => c.k === 'o')).map(([k]) => k));

export function revisarRegistro({ crudo, salida, registro, fuentes, gaiaDr3, sistemas, estrellas }) {
  const dr4 = cargarRegistroDr4(crudo);
  if (!dr4.hay) throw new Error(`No hay ${path.join(crudo, 'registro', 'dr3_neighbourhood.csv.gz')}: correr antes descargar_dr4.py registro`);
  const orbitas = conOrbita(sistemas);
  const nombres = new Map(estrellas.map(s => [String(s.i), s.n]));
  const filas = [];
  for (const r of registro) {
    const f = fuentes.get(r.hsb);
    if (!f || !r.gaia_dr3 || r.estado !== 'activa') continue;
    const g3 = gaiaDr3.get(r.gaia_dr3);
    const base = {
      hsb: r.hsb, nombre: r.nombre || nombres.get(r.hsb) || '', gaia_dr3: r.gaia_dr3, d_hoshi: num(f.d), fuente_d: f.fuente_d,
      plx_dr3: g3?.parallax ?? '', err_rel_dr3: num(g3?.parallax) > 0 ? red(num(g3.parallax_error) / num(g3.parallax), 3) : '',
      orbita_en_hoshi: orbitas.has(r.hsb) || orbitas.has(r.primaria_hsb) ? 'sí' : '',
      en_sistema_hoshi: sistemas[r.hsb] || sistemas[r.primaria_hsb] ? 'sí' : '',
    };
    if (r.gaia_revisar) {
      filas.push({ ...base, contraparte: '', veredicto_d: 'Gaia en revisión en el registro' });
      continue;
    }
    const c = contraparte(r.gaia_dr3, dr4.vecinos);
    const g = c.fila;
    const p = dr4.conAstrometria ? paralajeUtil(g) : { util: false, motivo: '' };
    const dHoshi = num(f.d);
    const v = g ? variabilidad(g.source_id, g, dr4.vari) : { clase: '', tabla: '', periodo: null, amplitud: null };
    filas.push({
      ...base, gaia_dr4: g?.source_id ?? '', contraparte: c.estado,
      plx_dr4: g?.parallax ?? '', err_rel_dr4: p.plx > 0 && p.err > 0 ? red(p.err / p.plx, 3) : '',
      ruwe_dr4: g?.ruwe ?? '', g_dr4: g?.phot_g_mean_mag ?? '', bp_rp_dr4: g?.bp_rp ?? '',
      d_dr4: p.util ? red(1000 / p.plx, 6) : '', cambio_d: p.util && dHoshi > 0 ? red((1000 / p.plx - dHoshi) / dHoshi, 3) : '',
      veredicto_d: !g ? 'sin contraparte en DR4' : dr4.conAstrometria ? veredictoDistancia(dHoshi, f.fuente_d, p) : SIN_ASTROMETRIA,
      motivo: p.motivo,
      rv_dr4: g?.radial_velocity ?? '', rv_error_dr4: g?.radial_velocity_error ?? '', vbroad_dr4: g?.vbroad ?? '',
      clase_variable: v.clase, tabla_variable: v.tabla, periodo_dias: red(v.periodo, 6), amplitud_g: red(v.amplitud, 3),
      ...(g ? binaria(g.source_id, dr4.nss) : {}),
    });
    const fila = filas[filas.length - 1];
    if (fila.par_optico_sep_mas) {
      fila.wds_optico = wdsOptico(sistemas[r.hsb] ?? sistemas[r.primaria_hsb], fila.par_optico_sep_mas.split(';').map(Number));
    }
  }
  const brillantes = brillantesEnHoshi(dr4.brillantes, estrellas, fuentes);
  const resumen = resumir(filas, brillantes);
  fs.mkdirSync(salida, { recursive: true });
  fs.writeFileSync(path.join(salida, 'revision_registro.csv.gz'), zlib.gzipSync(aCsv(COLUMNAS_REV_REG, filas)));
  fs.writeFileSync(path.join(salida, 'resumen_registro.json'), JSON.stringify(resumen, null, 1) + '\n');
  return { filas, resumen };
}

export function cargarContextoRegistro() {
  const fuentes = new Map(leerGz(FUENTES).map(f => [f.hsb, f]));
  return {
    registro: parse(fs.readFileSync(REGISTRO, 'utf8'), { columns: true, skip_empty_lines: true }),
    fuentes,
    gaiaDr3: new Map(leerGz(GAIA_DR3).map(g => [g.source_id, g])),
    sistemas: JSON.parse(fs.readFileSync(SISTEMAS, 'utf8')),
    estrellas: JSON.parse(fs.readFileSync(ESTRELLAS, 'utf8')),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (nombre, defecto) => {
    const i = process.argv.indexOf(nombre);
    return i > 0 ? process.argv[i + 1] : defecto;
  };
  const crudo = arg('--crudo', './data/raw/gaia_dr4'), salida = arg('--salida', DIR_DR4);
  const { filas, resumen } = revisarRegistro({ crudo, salida, ...cargarContextoRegistro() });
  console.log(`${filas.length} estrellas → ${path.join(salida, 'revision_registro.csv.gz')}`);
  console.log(JSON.stringify({ ...resumen, brillantes: `${resumen.brillantes.length} (ver resumen_registro.json)` }, null, 1));
}
