// scripts/catalog/revision_dr4_verificacion.js
// Cruza con Hoshi las tablas chicas de Gaia DR4 que baja descargar_dr4_cdn.js (tablas de los artículos de
// verificación de DR4 y las estrellas más brillantes). No cambia el catálogo: escribe propuestas para revisar en
// data/catalog/dr4/verificacion_*.csv y un resumen en data/catalog/dr4/resumen_verificacion.json.
//
//  - Estrellas más cercanas (nearest_stars_dynamics): ESA ajusta cada estrella con tres modelos (lineal, con
//    aceleración y con tirón). La distancia de DR4 solo se propone si los tres dan lo mismo (±1 %), es decir, si la
//    estrella no tiene una compañera que la mueva. Se busca en Hoshi por su Gaia DR3 y, si no, por posición (10″, o
//    60″ si la distancia también calza).
//  - Órbitas de pares resueltos (resolved_pair_orbit): se buscan en Hoshi por el Gaia de la primaria o de la
//    compañera y, si no, por posición (como las más cercanas). Si el par es una de las binarias que hoy se dibujan con
//    una sola elipse (G-01) y el período y el semieje calzan con ORB6 (±10 % y ±15 %), las masas de DR4 permitirían
//    dibujar las dos estrellas alrededor del centro de masas.
//  - Candidatos a exoplaneta (gaia_exoplanet_candidates) y binarias con agujero negro (bh_two_body_orbit): cuáles
//    tienen su estrella en Hoshi (por Gaia).
//  - Las más brillantes (bright_source_astrometry): búsqueda por posición, como en revision_registro_dr4.js.
// El número de fuente de DR4 se compara con el Gaia DR3 del registro: ESA advierte que puede cambiar, así que una
// fuente sin coincidencia no es necesariamente una estrella ausente.
//
// Uso: node scripts/catalog/revision_dr4_verificacion.js [--crudo data/raw/gaia_dr4] [--salida data/catalog/dr4]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parse } from 'csv-parse/sync';
import { aCsv, DIR_DR4, LISTA_BINARIAS } from './dr4_listas.js';
import { brillantesEnHoshi, cargarContextoRegistro } from './revision_registro_dr4.js';

const num = v => (v === undefined || v === null || v === '' ? null : Number(v));
const red = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(v) ? '' : +v.toPrecision(d));
const leerGz = ruta => (fs.existsSync(ruta) ? parse(zlib.gunzipSync(fs.readFileSync(ruta)).toString('utf8'), { columns: true, skip_empty_lines: true }) : []);
const MODELOS = ['lin', 'acc', 'jrk'];
// Enlace por posición: hasta 10″, o hasta 60″ si la distancia de Hoshi calza ±20 % (posición de otra época o
// de un par que Hoshi muestra como una sola estrella).
export const MODELOS_CALZAN = 0.01, SEP_CERCANA_ARCSEC = 10, SEP_CERCANA_MAX_ARCSEC = 60, D_CALZA = 0.2, D_MAX_CERCANA = 60;
export const PERIODO_CALZA = 0.1, SEMIEJE_CALZA = 0.15, D_MAX_PAR = 200;

const aRadec = s => {
  const r = Math.hypot(s.x, s.y, s.z);
  return { ra: ((Math.atan2(s.y, s.x) * 180 / Math.PI) + 360) % 360, dec: Math.asin(s.z / r) * 180 / Math.PI };
};
const sepArcsec = (a, b) => {
  const k = Math.PI / 180;
  const c = Math.sin(a.dec * k) * Math.sin(b.dec * k) + Math.cos(a.dec * k) * Math.cos(b.dec * k) * Math.cos((a.ra - b.ra) * k);
  return Math.acos(Math.min(1, Math.max(-1, c))) / k * 3600;
};
const aJ2000 = f => {
  const anos = 2000 - (num(f.ref_epoch) ?? 2017.5), dec = num(f.dec);
  return { ra: num(f.ra) + (num(f.pmra) ?? 0) * anos / 3.6e6 / Math.cos(dec * Math.PI / 180), dec: dec + (num(f.pmdec) ?? 0) * anos / 3.6e6 };
};
const porGaia = registro => new Map(registro.filter(r => r.gaia_dr3 && r.estado === 'activa').map(r => [r.gaia_dr3, r]));
const candidatasHasta = (estrellas, dMax) => estrellas.filter(s => s.d > 0 && s.d < dMax).map(s => ({ s, pos: aRadec(s) }));
// La estrella de Hoshi más cercana en el cielo a f (llevada a J2000): hasta 10″, o hasta 60″ si su distancia calza
// ±20 % con dRef.
function porPosicion(f, candidatas, dRef) {
  const pos = aJ2000(f);
  let mejor = null;
  for (const c of candidatas) {
    const x = sepArcsec(pos, c.pos);
    const vale = x <= SEP_CERCANA_ARCSEC || (x <= SEP_CERCANA_MAX_ARCSEC && dRef > 0 && Math.abs(c.s.d - dRef) / dRef <= D_CALZA);
    if (vale && (!mejor || x < mejor.sep)) mejor = { s: c.s, sep: x };
  }
  return mejor;
}

// ------------------------------------------------------------------ estrellas más cercanas

export function cercanas(filas, { registro, fuentes, estrellas }) {
  const gaia = porGaia(registro);
  const porHsb = new Map(estrellas.map(s => [String(s.i), s]));
  const candidatas = candidatasHasta(estrellas, D_MAX_CERCANA);
  const porFuente = new Map();
  for (const f of filas) {
    if (!porFuente.has(f.source_id)) porFuente.set(f.source_id, {});
    porFuente.get(f.source_id)[f.model_type] = f;
  }
  const out = [];
  for (const [id, m] of porFuente) {
    const base = m.lin ?? Object.values(m)[0];
    const d = Object.fromEntries(MODELOS.map(k => [k, num(m[k]?.distance_pc)]));
    const ds = Object.values(d).filter(Number.isFinite);
    const mediana = ds.slice().sort((a, b) => a - b)[Math.floor(ds.length / 2)];
    const dispersion = ds.length ? (Math.max(...ds) - Math.min(...ds)) / mediana : null;
    // En Hoshi: por Gaia DR3 y, si no, por posición.
    let s = null, sep = null, como = '';
    const r = base.dr3_source_id ? gaia.get(base.dr3_source_id) : null;
    if (r && porHsb.has(r.hsb)) {
      s = porHsb.get(r.hsb);
      como = 'Gaia DR3';
    } else {
      const p = porPosicion(base, candidatas, num(base.distance_pc));
      if (p) [s, sep, como] = [p.s, p.sep, 'posición'];
    }
    const calzan = dispersion !== null && dispersion < MODELOS_CALZAN;
    const dDr4 = calzan ? d.lin ?? mediana : null;
    out.push({
      source_id: id, dr3_source_id: base.dr3_source_id, nombre: base.common_name || base.simbad, gliese: base.gliese,
      tipo: base.objtype, espectro: base.sptype, multiplicidad: base.multiplicity,
      hsb: s?.i ?? '', nombre_hoshi: s?.n ?? '', enlace: como, sep_arcsec: red(sep, 2),
      d_hoshi: s ? red(s.d, 6) : '', fuente_d: s ? fuentes.get(String(s.i))?.fuente_d ?? '' : '',
      d_lin: red(d.lin, 6), d_acc: red(d.acc, 6), d_jrk: red(d.jrk, 6), dispersion_modelos: red(dispersion, 2),
      d_dr4: red(dDr4, 6), cambio_d: dDr4 && s ? red((dDr4 - s.d) / s.d, 3) : '',
      vr_km_s: base.rv_spect, u_km_s: base.gal_vel_u, v_km_s: base.gal_vel_v, w_km_s: base.gal_vel_w,
    });
  }
  return out;
}

// ------------------------------------------------------------------ órbitas de pares resueltos

export function paresConOrbita(filas, binarias, registro, estrellas = []) {
  const gaia = porGaia(registro);
  const porId = new Map(), porHsb = new Map();
  for (const b of binarias) {
    for (const k of ['primaria_gaia_dr3', 'companera_gaia_dr3']) if (b[k]) porId.set(b[k], b);
    for (const k of ['primaria_hsb', 'companera_hsb']) if (b[k]) porHsb.set(b[k], b);
  }
  const candidatas = candidatasHasta(estrellas, D_MAX_PAR);
  return filas.map(f => {
    const r = gaia.get(f.source_id) ?? gaia.get(f.source_id_secondary);
    let hsb = r?.hsb ?? '', enlace = r ? 'Gaia DR3' : '', sep = null;
    let b = porId.get(f.source_id) ?? porId.get(f.source_id_secondary) ?? porHsb.get(hsb);
    if (!b && !r) {
      const p = porPosicion(f, candidatas, num(f.parallax) > 0 ? 1000 / num(f.parallax) : null);
      if (p) [hsb, enlace, sep, b] = [String(p.s.i), 'posición', p.sep, porHsb.get(String(p.s.i))];
    }
    if (b && !hsb) [hsb, enlace] = [b.primaria_hsb, 'Gaia DR3'];
    const pDr4 = num(f.period), aDr4 = num(f.semi_major_axis) / 1000; // días, segundos de arco
    let veredicto = b ? '' : hsb ? 'en Hoshi, no en G-01' : 'no está en Hoshi';
    if (b) {
      const dp = Math.abs(pDr4 - num(b.p_dias)) / num(b.p_dias), da = Math.abs(aDr4 - num(b.a_arcsec)) / num(b.a_arcsec);
      veredicto = dp <= PERIODO_CALZA && da <= SEMIEJE_CALZA ? 'calza con ORB6: DR4 reparte las masas' : 'otra órbita que la de ORB6';
    }
    return {
      source_id: f.source_id, source_id_secundaria: f.source_id_secondary, hsb, enlace, sep_arcsec: red(sep, 2), wds: b?.wds ?? '', par: b?.par ?? '',
      p_orb6_dias: b?.p_dias ?? '', p_dr4_dias: red(pDr4, 6), a_orb6_arcsec: b?.a_arcsec ?? '', a_dr4_arcsec: red(aDr4, 5),
      e_orb6: b?.e ?? '', e_dr4: red(num(f.eccentricity), 3), m1_dr4: red(num(f.mass_primary), 3), m2_dr4: red(num(f.mass_secondary), 3),
      q_dr4: red(num(f.mass_ratio), 3), marcas: (f.flag ?? '').trim(), veredicto,
    };
  });
}

// ------------------------------------------------------------------ exoplanetas y agujeros negros

export function exoplanetas(filas, registro) {
  const gaia = porGaia(registro);
  return filas.map(f => ({
    source_id: f.source_id, candidato: f.gaia_candidate_id, confirmado: f.gaia_confirmed_id, sistema_conocido: f.known_system,
    origen: f.origin, solucion: f.solution_type, comentario: f.comments, hsb: gaia.get(f.source_id)?.hsb ?? '',
  }));
}

export function agujerosNegros(filas, registro) {
  const gaia = porGaia(registro);
  return filas.map(f => ({
    source_id: f.source_id, nombre: f.gaia_black_hole_name || f.gaia_black_hole_candidate_id, confianza: f.confidence_level,
    descartado_por: f.refute_reason, periodo_dias: red(num(f.period), 6), excentricidad: red(num(f.eccentricity), 3),
    m1: red(num(f.m1), 3), m2: red(num(f.m2), 3), d_pc: num(f.parallax) > 0 ? red(1000 / num(f.parallax), 4) : '',
    hsb: gaia.get(f.source_id)?.hsb ?? '',
  }));
}

// ------------------------------------------------------------------ resumen y salida

const contar = (filas, f) => {
  const c = {};
  for (const x of filas) {
    const k = f(x);
    if (k) c[k] = (c[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(c).sort((a, b) => b[1] - a[1]));
};
const tramo = c => (c === '' ? '' : Math.abs(c) < 0.01 ? 'cambio < 1 %' : Math.abs(c) < 0.05 ? '1–5 %' : Math.abs(c) <= 0.1 ? '5–10 %' : '> 10 %');

export function resumirVerificacion({ cerc, pares, exo, bh, brillantes }) {
  return {
    cercanas: {
      fuentes: cerc.length, en_hoshi: contar(cerc, f => (f.hsb !== '' ? f.enlace : 'no está en Hoshi')),
      modelos_calzan: cerc.filter(f => f.d_dr4 !== '').length, cambio_vs_hoshi: contar(cerc, f => tramo(f.cambio_d)),
      con_velocidad_radial: cerc.filter(f => f.vr_km_s !== '' && f.vr_km_s !== undefined).length,
      no_en_hoshi: cerc.filter(f => f.hsb === '').map(f => `${f.nombre} (${f.tipo} ${f.espectro}, ${f.d_lin || f.d_acc} pc)`),
    },
    pares_con_orbita: { orbitas: pares.length, veredicto: contar(pares, f => f.veredicto) },
    exoplanetas: {
      candidatos: exo.length, confirmados: exo.filter(f => f.confirmado).length,
      estrellas_en_hoshi: new Set(exo.filter(f => f.hsb !== '').map(f => f.hsb)).size, origen: contar(exo, f => f.origen),
    },
    agujeros_negros: {
      candidatos: bh.length, por_confianza: contar(bh, f => `nivel ${f.confianza}`),
      con_nombre: bh.filter(f => /^Gaia-BH\d+$/.test(f.nombre)).map(f => f.nombre),
      en_hoshi: bh.filter(f => f.hsb !== '').map(f => f.nombre),
    },
    brillantes: { filas: brillantes.length, en_hoshi: brillantes.filter(b => b.hsb !== '').length, utiles: brillantes.filter(b => b.util).length },
  };
}

export function revisarVerificacion({ crudo, salida, registro, fuentes, estrellas }) {
  const cdn = t => leerGz(path.join(crudo, 'cdn', `${t}.csv.gz`));
  const binarias = parse(fs.readFileSync(LISTA_BINARIAS, 'utf8'), { columns: true, skip_empty_lines: true });
  const cerc = cercanas(cdn('nearest_stars_dynamics'), { registro, fuentes, estrellas });
  const pares = paresConOrbita(cdn('resolved_pair_orbit'), binarias, registro, estrellas);
  const exo = exoplanetas(cdn('gaia_exoplanet_candidates'), registro);
  const bh = agujerosNegros(cdn('bh_two_body_orbit'), registro);
  const brillantes = brillantesEnHoshi(cdn('bright_source_astrometry'), estrellas, fuentes);
  fs.mkdirSync(salida, { recursive: true });
  const escribir = (nombre, filas) => {
    if (filas.length) fs.writeFileSync(path.join(salida, nombre), aCsv(Object.keys(filas[0]), filas));
  };
  escribir('verificacion_cercanas.csv', cerc);
  escribir('verificacion_pares_orbita.csv', pares);
  escribir('verificacion_exoplanetas.csv', exo.filter(f => f.hsb !== '' || f.confirmado));
  escribir('verificacion_agujeros_negros.csv', bh);
  escribir('verificacion_brillantes.csv', brillantes);
  const resumen = resumirVerificacion({ cerc, pares, exo, bh, brillantes });
  fs.writeFileSync(path.join(salida, 'resumen_verificacion.json'), JSON.stringify(resumen, null, 1) + '\n');
  return { cerc, pares, exo, bh, brillantes, resumen };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (nombre, defecto) => {
    const i = process.argv.indexOf(nombre);
    return i > 0 ? process.argv[i + 1] : defecto;
  };
  const ctx = cargarContextoRegistro();
  const { resumen } = revisarVerificacion({ crudo: arg('--crudo', './data/raw/gaia_dr4'), salida: arg('--salida', DIR_DR4), ...ctx });
  console.log(JSON.stringify(resumen, null, 1));
}
