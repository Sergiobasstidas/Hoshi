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
//  - Planetas ya conocidos por velocidad radial (rv_constrained_single/multiple_systems): si el bamboleo que ve Gaia
//    calza con el de la velocidad radial, la inclinación, el nodo y la masa real de cada planeta de Hoshi.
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
const EXOPLANETAS = './public/data/exoplanets.json';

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

// ------------------------------------------------------------------ planetas ya conocidos (rv_constrained_*)

// Planetas descubiertos por velocidad radial (período > 100 d, masa > 0,1 MJ) que ESA volvió a ajustar con la
// astrometría de Gaia, usando la órbita de la velocidad radial como guía. Si Gaia ve el bamboleo de la estrella, da
// la inclinación y el nodo de la órbita, y con ellos la masa real: m2_lower (m3_lower para la segunda Kepleriana) es la
// masa con flujo cero de la compañera, que en un planeta es la masa real; depende de la masa de la estrella (m1), que
// ESA estima con modelos, como las demás masas de planetas. Se usa la solución de menor BIC de cada estrella.
// Una órbita calza si el semieje del bamboleo (a0) es al menos 5 veces su error, el período no se aparta más de 5 %
// del de la velocidad radial, la inclinación tiene un error de 10° o menos y a0 calza con el que pide la velocidad
// radial (a0_rv, que ESA calcula con la masa de la literatura y, si esa masa es mínima, con i = 90°): se compara
// a0·sen i con masa mínima, o a0 con masa real, entre 0,8 y 1,25 veces. a0·sen i no depende de las masas
// (K·P·√(1−e²)/2π por la paralaje), así que un bamboleo que no calza delata otra cosa (otra compañera, ruido).
// El nodo es el ángulo de posición del nodo ascendente (donde la estrella se aleja), desde el norte hacia el este.
// La masa real que se propone usa solo la inclinación de Gaia: la masa mínima de la velocidad radial (de K, P, e y la
// masa de la estrella de la misma referencia) dividida por sen i. Así no se mezcla la masa de la estrella de ESA.
export const BAMBOLEO_SIG_MIN = 5, PERIODO_RV = 0.05, BAMBOLEO_CALZA = 1.25, INCLINACION_ERR_MAX = 10, MASA_ENANA_MJ = 13;
const MT_POR_MJ = 317.828, MSOL_EN_MJ = 1047.57, K_JUPITER = 28.4329;
// Masa mínima (MJ) de una órbita de velocidad radial: K en m/s, P en días, masa de la estrella en masas solares.
export function masaMinima(k, p, e, mEstrella) {
  if (!(k > 0 && p > 0 && mEstrella > 0) || e === null || !(e >= 0 && e < 1)) return null;
  const base = k * Math.cbrt(p / 365.25) * Math.sqrt(1 - e * e) / K_JUPITER;
  let m = base * mEstrella ** (2 / 3);
  for (let i = 0; i < 3; i++) m = base * (mEstrella + m / MSOL_EN_MJ) ** (2 / 3);
  return m;
}
const grados = v => (v === null ? null : v * 180 / Math.PI);
const errorMedio = (f, c) => (num(f[`${c}_error_p`]) !== null && num(f[`${c}_error_m`]) !== null ? (num(f[`${c}_error_p`]) + num(f[`${c}_error_m`])) / 2 : null);
const normalizar = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Planetas con órbita de Gaia en una fila: uno en la tabla de sistemas simples; en la de múltiples, la primera
// Kepleriana o, con el modelo de dos, también la segunda (sufijos 1 y 2).
function keplerianas(f, multiple) {
  const rv = k => ({
    letra: f[`param_ids${k}`], mRv: num(f[`m_plan_rv${k}`]), prov: f[`m_plan_rv_prov${k}`], a0Rv: num(f[`a0_rv${k}`]), pRv: num(f[`p_rv${k}`]),
    mMin: masaMinima(num(f[`k_rv${k}`]), num(f[`p_rv${k}`]), num(f[`e_rv${k}`]), num(f.m_star_rv)),
  });
  if (!multiple) return [{ k: '', m: num(f.m2_lower), ...rv('') }];
  const ks = /Multiple/.test(f.solution_type) ? ['1', '2'] : ['1'];
  return ks.map((k, i) => ({ k, m: num(i === 0 ? f.m2_lower : f.m3_lower), ...rv(k) }));
}

export function veredictoPlaneta({ sig, periodo, pRv, razon, incErr }) {
  if (!(sig >= BAMBOLEO_SIG_MIN)) return 'bamboleo débil';
  if (!(periodo > 0 && pRv > 0) || Math.abs(periodo / pRv - 1) > PERIODO_RV) return 'período distinto';
  if (razon === null) return 'sin bamboleo esperado';
  if (razon > BAMBOLEO_CALZA) return 'bamboleo mayor que el esperado';
  if (razon < 1 / BAMBOLEO_CALZA) return 'bamboleo menor que el esperado';
  if (!(incErr <= INCLINACION_ERR_MAX)) return 'inclinación imprecisa';
  return 'calza';
}

export function planetasConocidos(simples, multiples, registro, hoshi) {
  const gaia = porGaia(registro);
  const sistemas = new Map(hoshi.systems.map(s => [String(s.i), s]));
  const porNombre = new Map(hoshi.systems.map(s => [normalizar(s.h), s]));
  const salida = [];
  for (const [filas, multiple] of [[simples, false], [multiples, true]]) {
    const soluciones = new Map(), mejor = new Map();
    for (const f of filas) {
      soluciones.set(f.source_id, (soluciones.get(f.source_id) ?? 0) + 1);
      if (!mejor.has(f.source_id) || num(f.fit_bic) < num(mejor.get(f.source_id).fit_bic)) mejor.set(f.source_id, f);
    }
    for (const f of mejor.values()) {
      const hsb = gaia.get(f.source_id)?.hsb ?? '';
      const sistema = sistemas.get(hsb) ?? porNombre.get(normalizar(f.source_name));
      for (const p of keplerianas(f, multiple)) {
        const k = p.k, a0 = num(f[`semi_major_axis${k}`]), eA0 = errorMedio(f, `semi_major_axis${k}`);
        const inc = num(f[`inclination${k}`]), eInc = errorMedio(f, `inclination${k}`), periodo = num(f[`period${k}`]);
        const sig = a0 > 0 && eA0 > 0 ? a0 / eA0 : null;
        const razon = a0 > 0 && p.a0Rv > 0 && inc !== null ? (p.prov === 'Msini' ? a0 * Math.abs(Math.sin(inc)) : a0) / p.a0Rv : null;
        const letra = String(p.letra ?? '').trim();
        const candidatos = letra && sistema ? sistema.p.filter(x => x.n.endsWith(` ${letra}`)) : [];
        const h = candidatos.length === 1 ? candidatos[0] : null;
        const nodo = grados(num(f[`longitude_node${k}`]));
        salida.push({
          source_id: f.source_id, estrella: f.source_name, letra, hsb: hsb || (sistema ? String(sistema.i) : ''), planeta_hoshi: h?.n ?? '',
          solucion: f.solution_type.replace(/^OrbitalAlternative/, '').replace(/ExtRvConstrained$/, '') || 'Kepler', soluciones: soluciones.get(f.source_id),
          a0_mas: red(a0), a0_sobre_error: red(sig, 3), periodo_dias: red(periodo, 6), periodo_rv_dias: red(p.pRv, 6),
          razon_bamboleo: red(razon, 3), inclinacion: red(grados(inc), 4), inclinacion_error: red(grados(eInc), 2),
          nodo: nodo === null ? '' : red(((nodo % 360) + 360) % 360, 4),
          masa_minima_rv_mj: red(p.mMin, 4), masa_real_mj: p.mMin !== null && inc !== null && Math.abs(Math.sin(inc)) > 0 ? red(p.mMin / Math.abs(Math.sin(inc)), 4) : '',
          masa_dr4_mj: red(p.m, 4), masa_rv_mj: red(p.mRv, 4), masa_rv_tipo: p.prov ?? '',
          masa_hoshi_mj: h?.m > 0 ? red(h.m / MT_POR_MJ, 4) : '', masa_hoshi_tipo: h?.mp ?? '',
          inclinacion_hoshi: h?.inc ?? '', inclinacion_supuesta: /[ik]/.test(h?.s ?? '') ? 'sí' : '',
          veredicto: veredictoPlaneta({ sig, periodo, pRv: p.pRv, razon, incErr: grados(eInc) }),
        });
      }
    }
  }
  return salida;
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
const mediana = v => {
  const o = v.filter(Number.isFinite).sort((a, b) => a - b);
  return o.length ? o[Math.floor(o.length / 2)] : null;
};
const tramo = c => (c === '' ? '' : Math.abs(c) < 0.01 ? 'cambio < 1 %' : Math.abs(c) < 0.05 ? '1–5 %' : Math.abs(c) <= 0.1 ? '5–10 %' : '> 10 %');

export function resumirVerificacion({ cerc, pares, exo, bh, brillantes, conocidos = [] }) {
  const calzan = conocidos.filter(f => f.veredicto === 'calza' && f.planeta_hoshi);
  const clase = m => (m === '' ? '' : m > MASA_ENANA_MJ ? 'enana marrón' : 'planeta');
  const cambios = calzan.filter(f => f.masa_hoshi_mj !== '' && f.masa_real_mj !== '').map(f => Math.abs(f.masa_real_mj / f.masa_hoshi_mj - 1));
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
    planetas_conocidos: {
      planetas: conocidos.length, estrellas: new Set(conocidos.map(f => f.source_id)).size,
      en_hoshi: conocidos.filter(f => f.planeta_hoshi).length, veredicto_en_hoshi: contar(conocidos.filter(f => f.planeta_hoshi), f => f.veredicto),
      calzan_en_hoshi: calzan.length, con_inclinacion_supuesta: calzan.filter(f => f.inclinacion_supuesta).length,
      solo_masa_minima: calzan.filter(f => f.masa_hoshi_tipo === 'Msini').length,
      cambio_masa_mediano: red(mediana(cambios), 2), cambio_masa_mayor_30: cambios.filter(c => c > 0.3).length,
      cambian_de_clase: calzan.filter(f => f.masa_hoshi_mj !== '' && f.masa_real_mj !== '' && clase(f.masa_hoshi_mj) !== clase(f.masa_real_mj))
        .map(f => `${f.planeta_hoshi}: ${f.masa_hoshi_mj} → ${f.masa_real_mj} MJ`),
    },
  };
}

export function revisarVerificacion({ crudo, salida, registro, fuentes, estrellas, rutaExoplanetas = EXOPLANETAS }) {
  const cdn = t => leerGz(path.join(crudo, 'cdn', `${t}.csv.gz`));
  const binarias = parse(fs.readFileSync(LISTA_BINARIAS, 'utf8'), { columns: true, skip_empty_lines: true });
  const cerc = cercanas(cdn('nearest_stars_dynamics'), { registro, fuentes, estrellas });
  const pares = paresConOrbita(cdn('resolved_pair_orbit'), binarias, registro, estrellas);
  const exo = exoplanetas(cdn('gaia_exoplanet_candidates'), registro);
  const bh = agujerosNegros(cdn('bh_two_body_orbit'), registro);
  const brillantes = brillantesEnHoshi(cdn('bright_source_astrometry'), estrellas, fuentes);
  const conocidos = planetasConocidos(cdn('rv_constrained_single_systems'), cdn('rv_constrained_multiple_systems'), registro,
    JSON.parse(fs.readFileSync(rutaExoplanetas, 'utf8')));
  fs.mkdirSync(salida, { recursive: true });
  const escribir = (nombre, filas) => {
    if (filas.length) fs.writeFileSync(path.join(salida, nombre), aCsv(Object.keys(filas[0]), filas));
  };
  escribir('verificacion_cercanas.csv', cerc);
  escribir('verificacion_pares_orbita.csv', pares);
  escribir('verificacion_exoplanetas.csv', exo.filter(f => f.hsb !== '' || f.confirmado));
  escribir('verificacion_agujeros_negros.csv', bh);
  escribir('verificacion_brillantes.csv', brillantes);
  escribir('verificacion_planetas_conocidos.csv', conocidos);
  const resumen = resumirVerificacion({ cerc, pares, exo, bh, brillantes, conocidos });
  fs.writeFileSync(path.join(salida, 'resumen_verificacion.json'), JSON.stringify(resumen, null, 1) + '\n');
  return { cerc, pares, exo, bh, brillantes, conocidos, resumen };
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
