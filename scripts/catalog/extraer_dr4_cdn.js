// scripts/catalog/extraer_dr4_cdn.js
// Lo mismo que `descargar_dr4.py descargar` (las listas de G-01), sin los servicios TAP: lee los archivos Parquet de
// Gaia DR4 de la copia de archivos de ESA y escribe en data/raw/gaia_dr4/cdn_g01/ los mismos CSV, con las mismas
// columnas, para cruzarlos con `node scripts/catalog/cruce_dr4.js --crudo data/raw/gaia_dr4/cdn_g01`.
//
//  1. dr3_neighbourhood: las filas cuyo dr3_source_id está en las listas.
//  2. gaia_source (581 GB, no se baja entera): ESA reparte cada tabla en regiones del cielo, píxeles HEALPix anidados
//     de nivel 2 a 6 que se leen del propio source_id. De los archivos de la región de cada fuente se piden por rango
//     HTTP solo el pie, los índices y las páginas que pueden tener esas fuentes (unos 2 MB por estrella). Sus columnas
//     se unen a cada vecino como el LEFT JOIN de la consulta TAP: vacías si la fuente no está en gaia_source.
//  3. Estrellas no simples (nss_*, con sus *_supp): las filas de esos source_id de DR4 (en los pares resueltos, como
//     primaria o como secundaria).
//  Cada archivo se lee del disco si ya se bajó entero con descargar_dr4_cdn.js (mismo tamaño que publica ESA) y si
//  no, por rango HTTP. hipparcos2_best_neighbour no está en el CDN: las órbitas que solo tienen número HIP quedan sin
//  contraparte en el cruce. Lo leído de cada archivo se guarda al paso en <salida>/partes/: si se corta, al volver a
//  correrlo sigue donde quedó. <salida>/FUENTES.md anota archivos, bytes pedidos, filas y fecha.
//
// Con `registro`, para todos los Gaia DR3 del registro HSB y de CNS5, solo de las tablas ya bajadas enteras: vecinos
// DR3 → DR4 (sin gaia_source) y estrellas no simples, a data/raw/gaia_dr4/cdn_registro/registro/, para
// revision_registro_dr4.js --crudo data/raw/gaia_dr4/cdn_registro.
// Con `planetas`, en cambio, saca las órbitas y masas de las tablas de estrellas no simples para los candidatos a
// planeta de Gaia (gaia_exoplanet_candidates, bajada con descargar_dr4_cdn.js) a data/raw/gaia_dr4/cdn_planetas/.
//
// Uso: node scripts/catalog/extraer_dr4_cdn.js [registro | planetas] [--local data/raw/gaia_dr4/cdn]
//      [--salida data/raw/gaia_dr4/cdn_g01] [--paralelo 6] [--pedidos 16]

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parse } from 'csv-parse/sync';
import { asyncBufferFromFile, parquetMetadataAsync, parquetScan, parquetSchema } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { AGENTE, CDN, NSS, NSS_EXTRA, PRODUCTOS, VARIABLES, enParalelo, filasACsv, valor } from './descargar_dr4_cdn.js';
import { LISTA_BINARIAS, LISTA_DISTANCIAS } from './dr4_listas.js';

export const GAIA_SOURCE = 'GaiaSource';
// Las columnas de COLUMNAS en descargar_dr4.py (un test comprueba que no se desfasen).
export const COLUMNAS = {
  gaia_source: ['source_id', 'ra', 'dec', 'ref_epoch', 'parallax', 'parallax_error', 'parallax_over_error', 'pmra',
    'pmra_error', 'pmdec', 'pmdec_error', 'ruwe', 'phot_g_mean_mag', 'bp_rp', 'radial_velocity',
    'radial_velocity_error', 'has_systemic_rv', 'astrometry_origin', 'unreliable_astrometry', 'astrometric_params',
    'tentative_parallax_bias', 'phot_bp_mean_mag', 'phot_rp_mean_mag', 'unreliable_g_photometry', 'phot_variable_flag',
    'phot_variable_best_class', 'vbroad', 'vbroad_error', 'teff', 'logg', 'mh', 'ap_origin'],
  dr3_neighbourhood: ['source_id', 'dr3_source_id', 'angular_distance', 'magnitude_difference',
    'proper_motion_propagation', 'probable_match'],
  nss_two_body_orbit: ['source_id', 'solution_type', 'significance', 'flags', 'parallax', 'parallax_error', 'period',
    'period_error', 't_periastron', 'eccentricity', 'eccentricity_error', 'inclination', 'arg_periastron',
    'pos_ascending_node', 'semi_major_axis', 'semi_major_axis_error', 'mass_ratio', 'mass_ratio_error',
    'semi_amplitude_primary', 'semi_amplitude_secondary', 'g_luminosity_ratio'],
  nss_resolved_pair: ['source_id', 'source_id_secondary', 'solution_type', 'parallax', 'parallax_error', 'separation',
    'separation_au', 'position_angle', 'fractional_mass_from_acceleration', 'total_mass_from_separation_au',
    'physical_flags', 'efficiency', 'astrometric_jitter'],
  nss_masses: ['source_id', 'combination_method', 'm1', 'm1_lower', 'm1_upper', 'm2', 'm2_lower', 'm2_upper',
    'fluxratio', 'm1_ref', 'flag'],
};
for (const t of ['nss_two_body_orbit', 'nss_resolved_pair', 'nss_masses']) COLUMNAS[`${t}_supp`] = COLUMNAS[t];
Object.assign(COLUMNAS, {
  vari_cepheid: ['source_id', 'pf', 'pf_error', 'p1_o', 'peak_to_peak_g', 'type_best_classification',
    'mode_best_classification', 'reference_time_g'],
  vari_rrlyrae: ['source_id', 'pf', 'pf_error', 'p1_o', 'peak_to_peak_g', 'best_classification', 'reference_time_g'],
  vari_eclipsing_binary: ['source_id', 'frequency', 'frequency_error', 'reference_time', 'derived_primary_ecl_depth',
    'derived_primary_ecl_duration', 'derived_secondary_ecl_depth', 'derived_secondary_ecl_phase', 'model_type',
    'global_ranking'],
  vari_long_period_variable: ['source_id', 'model_phot_frequency', 'model_phot_frequency_error', 'model_g_amplitude',
    'model_g_mean_mag', 'model_reference_time', 'chemical_type', 'score_lpv'],
  vari_planetary_transit: ['source_id', 'transit_period', 'transit_depth', 'transit_duration', 'transit_reference_time',
    'num_in_transit'],
  vari_compact_companion: ['source_id', 'period', 'period_error', 'mod_min_mass_ratio'],
  vari_flaring_star: ['source_id', 'num_flares'],
  nss_multiple_orbits: ['source_id', 'solution_type', 'subtype', 'significance', 'flags', 'parallax', 'parallax_error',
    'period', 'period_error', 't_periastron', 'eccentricity', 'eccentricity_error', 'inclination', 'arg_periastron',
    'pos_ascending_node', 'semi_major_axis', 'semi_major_axis_error', 'semi_amplitude_primary', 'semi_amplitude_secondary',
    'period2', 'period2_error', 't_periastron2', 'eccentricity2', 'eccentricity2_error', 'inclination2', 'arg_periastron2',
    'pos_ascending_node2', 'semi_major_axis2', 'semi_major_axis2_error', 'semi_amplitude_primary2', 'mass_function'],
  nss_acceleration_astro: ['source_id', 'solution_type', 'significance', 'flags', 'parallax', 'parallax_error',
    'acceleration_ra', 'acceleration_ra_error', 'acceleration_dec', 'acceleration_dec_error', 'derivative_acceleration_ra',
    'derivative_acceleration_ra_error', 'derivative_acceleration_dec', 'derivative_acceleration_dec_error', 'ruwe'],
  nss_non_linear_spectro: ['source_id', 'solution_type', 'mean_velocity', 'mean_velocity_error', 'first_derivative_velocity',
    'first_derivative_velocity_error', 'second_derivative_velocity', 'second_derivative_velocity_error', 'degree_of_trend'],
  nss_vim_fl: ['source_id', 'solution_type', 'significance', 'vim_d_ra', 'vim_d_ra_error', 'vim_d_dec', 'vim_d_dec_error'],
  optical_pair: ['source_id', 'source_id_secondary', 'separation', 'acceleration_flag'],
});
for (const t of ['nss_multiple_orbits', 'nss_acceleration_astro']) COLUMNAS[`${t}_supp`] = COLUMNAS[t];
// Tablas que se leen solo si ya están bajadas enteras: otras soluciones de estrellas no simples y variabilidad.
export const EXTRAS = [...NSS_EXTRA, ...VARIABLES, 'vari_planetary_transit'];
// Las tablas de pares se buscan por cualquiera de las dos estrellas.
export const clavesDe = tabla => (/resolved_pair|optical_pair/.test(tabla) ? ['source_id', 'source_id_secondary'] : ['source_id']);
// Columnas de dr3_neighbourhood.csv: las del vecino y, unidas, las de gaia_source (como la consulta «vecinos»).
export const COLUMNAS_VECINOS = [...COLUMNAS.dr3_neighbourhood, ...COLUMNAS.gaia_source.slice(1)];

// ------------------------------------------------------------------ regiones del cielo

// Camino HEALPix anidado de nivel 12 de un source_id: el píxel base (0-9, A, B) y un dígito 0-3 por nivel.
export function caminoHealpix(sourceId) {
  const h = BigInt(sourceId) >> 35n;
  let camino = Number(h >> 24n).toString(16).toUpperCase();
  for (let k = 11; k >= 0; k--) camino += Number((h >> BigInt(2 * k)) & 3n);
  return camino;
}

// Región del CDN (la más profunda que calce) que contiene a un source_id, o null.
export function regionDe(sourceId, regiones) {
  const camino = caminoHealpix(sourceId);
  for (let n = camino.length; n > 0; n--) if (regiones.has(camino.slice(0, n))) return camino.slice(0, n);
  return null;
}

// [{ relativo: 'data/region=…/….parquet', bytes, region }] de un _data_file_sizes.txt de ESA.
export function leerTamanos(texto) {
  return texto.split('\n').map(l => l.trim().split(/\s+/)).filter(p => p.length === 2 && /\.parquet$/.test(p[0]))
    .map(([ruta, bytes]) => {
      const relativo = ruta.replace(/^\.\//, '');
      return { relativo, bytes: Number(bytes), region: relativo.match(/region=([^/]+)\//)?.[1] ?? null };
    });
}

// ------------------------------------------------------------------ lectura

// A lo más n tareas a la vez entre todos los que lo usen.
export function limitador(n) {
  let activas = 0;
  const cola = [];
  return async fn => {
    while (activas >= n) await new Promise(ok => cola.push(ok));
    activas++;
    try {
      return await fn();
    } finally {
      activas--;
      cola.shift()?.();
    }
  };
}

// Archivo remoto para hyparquet: cada trozo es un pedido por rango HTTP, con reintentos y contando lo pedido.
export function bufferRemoto(url, bytes, { turno = fn => fn(), cuenta = { pedidos: 0, bytes: 0 }, intentos = 6, espera = 2000 } = {}) {
  return {
    byteLength: bytes,
    slice(desde, hasta = bytes) {
      return turno(async () => {
        let ultimo;
        for (let i = 0; i < intentos; i++) {
          try {
            const r = await fetch(url, { headers: { 'User-Agent': AGENTE, Range: `bytes=${desde}-${hasta - 1}` }, signal: AbortSignal.timeout(180000) });
            if (r.status !== 206) throw new Error(`${url}: HTTP ${r.status} a un pedido por rango`);
            const trozo = await r.arrayBuffer();
            if (trozo.byteLength !== hasta - desde) throw new Error(`${url}: llegaron ${trozo.byteLength} bytes de ${hasta - desde}`);
            cuenta.pedidos++;
            cuenta.bytes += trozo.byteLength;
            return trozo;
          } catch (err) {
            ultimo = err;
          }
          await new Promise(ok => setTimeout(ok, espera * 2 ** i));
        }
        throw ultimo;
      });
    },
  };
}

// Metadatos de un archivo, leídos una sola vez (en uno remoto, el pie del archivo).
const leidos = new WeakMap();
function metadatos(file) {
  if (!leidos.has(file)) leidos.set(file, parquetMetadataAsync(file, { initialFetchSize: 1 << 16 }));
  return leidos.get(file);
}

// Busca un conjunto de identificadores en las columnas `claves` de una tabla.
// Con muchos identificadores (todo el registro) no se usan los índices de página: comparar cada página con todos
// costaría más que leer el archivo entero, y esos archivos se leen del disco.
export const MAX_PODA = 5000;
export function buscador(ids, claves = ['source_id']) {
  const lista = [...new Set(ids.map(String))].map(BigInt);
  const filtro = lista.length > MAX_PODA ? undefined
    : claves.length === 1 ? { [claves[0]]: { $in: lista } } : { $or: claves.map(k => ({ [k]: { $in: lista } })) };
  return { claves, conjunto: new Set(lista.map(String)), filtro };
}

// Filas de un archivo con alguno de los identificadores de `busca` en sus claves, solo con `columnas`. El mínimo y el
// máximo de cada página (índices de página) descartan lo que no puede tenerlos: de cada tramo que queda se leen
// primero las claves y, solo si alguna fila sirve, las demás columnas. La comparación fila a fila usa un Set.
export async function leerFiltrado(file, columnas, busca) {
  const metadata = await metadatos(file);
  const hay = new Set(parquetSchema(metadata).children.map(c => c.element.name));
  const faltan = [...columnas, ...busca.claves].filter(c => !hay.has(c));
  if (faltan.length) throw new Error(`faltan columnas: ${faltan.join(', ')}`);
  if (!Number(metadata.num_rows)) return [];
  const leer = [...new Set([...busca.claves, ...columnas])];
  const scan = await parquetScan({ file, metadata, columns: leer, pruningFilter: busca.filtro, compressors, usePageIndex: Boolean(busca.filtro) });
  const filas = [];
  for (const { rowStart, rowEnd } of scan.ranges) {
    const claves = await Promise.all(busca.claves.map(column => scan.readColumn({ column, rowStart, rowEnd })));
    const sirven = [];
    for (let i = 0; i < rowEnd - rowStart; i++) if (claves.some(v => busca.conjunto.has(String(v[i])))) sirven.push(i);
    if (!sirven.length) continue;
    const datos = await Promise.all(columnas.map(column => scan.readColumn({ column, rowStart, rowEnd })));
    for (const i of sirven) filas.push(Object.fromEntries(columnas.map((c, k) => [c, datos[k][i]])));
  }
  return filas;
}

// Mínimo y máximo de una columna entera en cada grupo de filas de un archivo (de los metadatos).
async function rangos(file, columna) {
  const metadata = await metadatos(file);
  return metadata.row_groups.map(g => {
    const s = g.columns.find(c => c.meta_data?.path_in_schema[0] === columna)?.meta_data?.statistics ?? {};
    return { min: s.min_value ?? s.min ?? null, max: s.max_value ?? s.max ?? null };
  });
}

const sha = texto => crypto.createHash('sha256').update(texto).digest('hex');
const filaATexto = f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, valor(v)]));

// Lo leído de cada archivo queda en una línea de <dir>/<tabla>.jsonl apenas termina: al volver a correr no se pide
// de nuevo. Una línea cortada (proceso interrumpido) se ignora.
function partes(dir, tabla) {
  const ruta = path.join(dir, `${tabla}.jsonl`);
  const hechas = new Map();
  if (fs.existsSync(ruta)) {
    for (const linea of fs.readFileSync(ruta, 'utf8').split('\n')) {
      try {
        const p = JSON.parse(linea);
        hechas.set(p.archivo, p.filas);
      } catch { /* línea vacía o cortada */ }
    }
  }
  return {
    hechas,
    guardar(archivo, filas) {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(ruta, JSON.stringify({ archivo, filas }) + '\n');
      hechas.set(archivo, filas);
    },
  };
}

// ------------------------------------------------------------------ extracción

export function idsDeListas(binarias = LISTA_BINARIAS, distancias = LISTA_DISTANCIAS) {
  const leer = r => parse(fs.readFileSync(r, 'utf8'), { columns: true, skip_empty_lines: true });
  const dr3 = new Set(), hip = new Set();
  let soloHip = 0;
  for (const f of leer(binarias)) {
    for (const v of [f.primaria_gaia_dr3, f.companera_gaia_dr3]) if (v) dr3.add(v);
    if (f.primaria_hip) hip.add(f.primaria_hip);
    if (f.primaria_hip && !f.primaria_gaia_dr3) soloHip++;
  }
  for (const f of leer(distancias)) {
    for (const v of [f.gaia_dr3_lista, f.gaia_dr3_registro]) if (v) dr3.add(v);
    if (f.hip) hip.add(f.hip);
  }
  const orden = (a, b) => (BigInt(a) < BigInt(b) ? -1 : 1);
  return { dr3: [...dr3].sort(orden), hip: [...hip].sort((a, b) => a - b), soloHip };
}

// Gaia DR3 del registro HSB y de CNS5 (los mismos que el paso `registro` de descargar_dr4.py).
export function idsRegistro(registro = './data/catalog/hsb_registro.csv', cns5 = './data/raw/cns5/cns5_main.csv') {
  const leer = r => parse(fs.readFileSync(r, 'utf8'), { columns: true, skip_empty_lines: true });
  const ids = new Set(leer(registro).map(f => f.gaia_dr3).filter(Boolean));
  if (fs.existsSync(cns5)) for (const f of leer(cns5)) if (f.gaia_edr3_id) ids.add(f.gaia_edr3_id);
  return [...ids].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
}

// Vecinos con las columnas de gaia_source unidas (vacías si la fuente no está en gaia_source).
export function unirVecinos(vecinos, gaia) {
  const porId = new Map(gaia.map(g => [String(g.source_id), g]));
  return vecinos.map(v => {
    const g = porId.get(String(v.source_id)) ?? {};
    return Object.fromEntries(COLUMNAS_VECINOS.map((c, i) => [c, i < COLUMNAS.dr3_neighbourhood.length ? v[c] : g[c]]));
  }).sort((a, b) => {
    const x = BigInt(a.dr3_source_id) - BigInt(b.dr3_source_id);
    return x !== 0n ? (x < 0n ? -1 : 1) : BigInt(a.source_id) < BigInt(b.source_id) ? -1 : 1;
  });
}

export class Extractor {
  constructor({ local = './data/raw/gaia_dr4/cdn', salida = './data/raw/gaia_dr4/cdn_g01', paralelo = 6, pedidos = 16, cdn = CDN, soloLocal = false, avisar = () => {} } = {}) {
    Object.assign(this, { local, salida, paralelo, cdn, soloLocal, avisar });
    this.turno = limitador(pedidos);
    this.cuenta = {};
  }

  async archivos(producto) {
    const r = await fetch(`${this.cdn}/${producto}/_data_file_sizes.txt`, { headers: { 'User-Agent': AGENTE }, signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`${producto}/_data_file_sizes.txt: HTTP ${r.status}`);
    const lista = leerTamanos(await r.text());
    if (!lista.length) throw new Error(`${producto}: _data_file_sizes.txt sin archivos`);
    return lista;
  }

  // Del disco si ya se bajó entero; si no, por rango HTTP.
  async abrir(tabla, producto, a) {
    const c = (this.cuenta[tabla] ??= { locales: 0, remotos: 0, pedidos: 0, bytes: 0 });
    const ruta = this.local && path.join(this.local, tabla, a.relativo);
    if (ruta && fs.existsSync(ruta) && fs.statSync(ruta).size === a.bytes) {
      c.locales++;
      return asyncBufferFromFile(ruta);
    }
    if (this.soloLocal) throw new Error(`${tabla}: falta ${ruta ?? a.relativo} (bajarla entera antes con descargar_dr4_cdn.js ${tabla})`);
    c.remotos++;
    return bufferRemoto(`${this.cdn}/${producto}/${a.relativo}`, a.bytes, { turno: this.turno, cuenta: c });
  }

  // ¿Está la tabla entera en el disco (todos los archivos de la lista, con el tamaño que da ESA)?
  completa(tabla, lista) {
    return Boolean(this.local) && lista.every(a => {
      const ruta = path.join(this.local, tabla, a.relativo);
      return fs.existsSync(ruta) && fs.statSync(ruta).size === a.bytes;
    });
  }

  // Filas de una tabla (todos sus archivos) con alguno de los identificadores de `busca`, guardando al paso.
  async recorrer(tabla, producto, columnas, busca, dirPartes, lista) {
    const p = partes(dirPartes, tabla);
    const pendientes = lista.filter(a => !p.hechas.has(a.relativo));
    let listos = lista.length - pendientes.length;
    await enParalelo(pendientes, this.paralelo, async a => {
      const filas = await leerFiltrado(await this.abrir(tabla, producto, a), columnas, busca);
      p.guardar(a.relativo, filas.map(filaATexto));
      if (++listos % 200 === 0) this.avisar(`${tabla}: ${listos}/${lista.length} archivos`);
    });
    return lista.flatMap(a => p.hechas.get(a.relativo) ?? []);
  }

  async extraer(dr3) {
    const dirPartes = path.join(this.salida, 'partes', sha(dr3.join(',')).slice(0, 12));
    // 1. Vecinos DR4 de cada source_id de DR3 (cualquier región: la fuente DR4 puede caer en un píxel vecino).
    const productoN = PRODUCTOS.dr3_neighbourhood;
    const vecinos = await this.recorrer('dr3_neighbourhood', productoN, COLUMNAS.dr3_neighbourhood,
      buscador(dr3, ['dr3_source_id']), dirPartes, await this.archivos(productoN));
    const dr4 = [...new Set(vecinos.map(v => v.source_id))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    this.avisar(`dr3_neighbourhood: ${vecinos.length} vecinos de ${new Set(vecinos.map(v => v.dr3_source_id)).size} de ${dr3.length} source_id de DR3; ${dr4.length} fuentes de DR4`);

    // 2. gaia_source: solo los archivos de la región de cada fuente cuyo rango de source_id la contiene.
    const listaG = await this.archivos(GAIA_SOURCE);
    const regiones = new Set(listaG.map(a => a.region));
    const porRegion = new Map();
    for (const id of dr4) {
      const r = regionDe(id, regiones);
      if (!porRegion.has(r)) porRegion.set(r, []);
      porRegion.get(r).push(id);
    }
    const p = partes(dirPartes, 'gaia_source');
    const tareas = listaG.filter(a => porRegion.has(a.region));
    let listos = 0;
    await enParalelo(tareas.filter(a => !p.hechas.has(a.relativo)), this.paralelo, async a => {
      const file = await this.abrir('gaia_source', GAIA_SOURCE, a);
      const rg = await rangos(file, 'source_id');
      const ids = porRegion.get(a.region).filter(id => rg.some(g => (g.min === null || BigInt(id) >= g.min) && (g.max === null || BigInt(id) <= g.max)));
      const filas = ids.length ? await leerFiltrado(file, COLUMNAS.gaia_source, buscador(ids)) : [];
      p.guardar(a.relativo, filas.map(filaATexto));
      if (++listos % 100 === 0) this.avisar(`gaia_source: ${listos}/${tareas.length} archivos`);
    });
    const gaia = tareas.flatMap(a => p.hechas.get(a.relativo) ?? []);
    this.avisar(`gaia_source: ${gaia.length} de ${dr4.length} fuentes, en ${tareas.length} archivos de ${porRegion.size} regiones`);

    // 3. Estrellas no simples de esas fuentes, y lo que haya de las tablas extra.
    const nss = await this.nssDe(dr4, dirPartes);
    const extras = await this.extrasDe(dr4, dirPartes);
    return { vecinos: unirVecinos(vecinos, gaia), nss, extras, dr3: dr3.length, dr4: dr4.length, gaia: gaia.length };
  }

  // Estrellas no simples de unas fuentes de DR4 (en los pares resueltos, como primaria o como secundaria).
  async nssDe(dr4, dirPartes, tablas = NSS) {
    const nss = {};
    for (const t of tablas) {
      nss[t] = await this.recorrer(t, PRODUCTOS[t], COLUMNAS[t], buscador(dr4, clavesDe(t)), dirPartes, await this.archivos(PRODUCTOS[t]));
      this.avisar(`${t}: ${nss[t].length} filas`);
    }
    return nss;
  }

  // Filas de las tablas EXTRAS que ya estén bajadas enteras; una a medio bajar se omite (y se avisa).
  async extrasDe(dr4, dirPartes) {
    const out = {};
    for (const t of EXTRAS) {
      if (!this.local || !fs.existsSync(path.join(this.local, t))) continue;
      const lista = await this.archivos(PRODUCTOS[t]);
      if (!this.completa(t, lista)) {
        this.avisar(`${t}: a medio bajar, se omite`);
        continue;
      }
      out[t] = await this.recorrer(t, PRODUCTOS[t], COLUMNAS[t], buscador(dr4, clavesDe(t)), dirPartes, lista);
      this.avisar(`${t}: ${out[t].length} filas`);
    }
    return out;
  }

  // Todo el registro: vecinos DR4 de cada Gaia DR3 (sin las columnas de gaia_source, que no se baja) y sus estrellas
  // no simples. Solo con las tablas ya bajadas enteras.
  async registro(dr3) {
    const dirPartes = path.join(this.salida, 'partes', sha(dr3.join(',')).slice(0, 12));
    const vecinos = await this.recorrer('dr3_neighbourhood', PRODUCTOS.dr3_neighbourhood, COLUMNAS.dr3_neighbourhood,
      buscador(dr3, ['dr3_source_id']), dirPartes, await this.archivos(PRODUCTOS.dr3_neighbourhood));
    const dr4 = [...new Set(vecinos.map(v => v.source_id))];
    this.avisar(`dr3_neighbourhood: ${vecinos.length} vecinos de ${dr3.length} source_id de DR3; ${dr4.length} fuentes de DR4`);
    const nss = await this.nssDe(dr4, dirPartes);
    const extras = await this.extrasDe(dr4, dirPartes);
    return { vecinos, nss, extras, dr3: dr3.length, dr4: dr4.length };
  }

  // Órbitas y masas de DR4 de los candidatos a planeta de Gaia (sus source_id ya son de DR4).
  async planetas(ids) {
    const dirPartes = path.join(this.salida, 'partes', sha(ids.join(',')).slice(0, 12));
    const nss = await this.nssDe(ids, dirPartes, NSS_PLANETAS);
    const extras = await this.extrasDe(ids, dirPartes);
    return { nss, extras, ids: ids.length };
  }

  // Escribe los CSV y <salida>/FUENTES.md. salidas: [{ archivo (o null si va unida a otro), tabla, columnas, filas }].
  escribir(titulo, descripcion, salidas) {
    fs.mkdirSync(this.salida, { recursive: true });
    for (const x of salidas) if (x.archivo) fs.writeFileSync(path.join(this.salida, x.archivo), filasACsv(x.columnas, x.filas));
    const fecha = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
    const c = t => this.cuenta[t] ?? { locales: 0, remotos: 0, pedidos: 0, bytes: 0 };
    const lineas = [
      `# Fuentes de \`${titulo}\``, '',
      `Gaia DR4 (ESA/Gaia/DPAC), leída de la copia de archivos de ESA (${this.cdn}) con`
      + ` \`node scripts/catalog/extraer_dr4_cdn.js\`, ${descripcion} Licencia: CC BY-SA 3.0 IGO.`, '',
      '| Archivo | Producto | Filas | Archivos leídos del disco | Archivos leídos por rango HTTP | Pedidos HTTP | Bytes pedidos | Fecha |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
      ...salidas.map(x => `| ${x.archivo ? `\`${x.archivo}\`` : x.nota} | \`${x.tabla === 'gaia_source' ? GAIA_SOURCE : PRODUCTOS[x.tabla]}\``
        + ` | ${x.filas.length ?? x.filas} | ${c(x.tabla).locales} | ${c(x.tabla).remotos} | ${c(x.tabla).pedidos} | ${c(x.tabla).bytes} | ${fecha} |`),
      '', 'Las cuentas de archivos y bytes son las de la última corrida: lo ya leído en corridas anteriores queda en `partes/`.', '',
    ];
    fs.writeFileSync(path.join(this.salida, 'FUENTES.md'), lineas.join('\n'));
  }
}

export const NSS_PLANETAS = ['nss_two_body_orbit', 'nss_two_body_orbit_supp', 'nss_masses', 'nss_masses_supp'];
export const CANDIDATOS_PLANETA = './data/raw/gaia_dr4/cdn/gaia_exoplanet_candidates.csv.gz';

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opcion = (nombre, defecto) => (args.includes(nombre) ? args[args.indexOf(nombre) + 1] : defecto);
  const planetas = args.includes('planetas'), registro = args.includes('registro');
  const resumen = r => Object.entries({ ...r.nss, ...r.extras }).map(([t, filas]) => `${t} ${filas.length}`).join(', ');
  const ex = new Extractor({
    local: opcion('--local', './data/raw/gaia_dr4/cdn'),
    salida: opcion('--salida', planetas ? './data/raw/gaia_dr4/cdn_planetas' : registro ? './data/raw/gaia_dr4/cdn_registro' : './data/raw/gaia_dr4/cdn_g01'),
    paralelo: Number(opcion('--paralelo', 6)), pedidos: Number(opcion('--pedidos', 16)), soloLocal: registro,
    avisar: m => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`),
  });
  if (registro) {
    const dr3 = idsRegistro();
    console.log(`Registro HSB y CNS5: ${dr3.length} source_id de Gaia DR3`);
    const r = await ex.registro(dr3);
    const dir = path.join(ex.salida, 'registro');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'dr3_neighbourhood.csv.gz'), zlib.gzipSync(filasACsv(COLUMNAS.dr3_neighbourhood, r.vecinos)));
    for (const t of NSS) fs.writeFileSync(path.join(dir, `${t}.csv`), filasACsv(COLUMNAS[t], r.nss[t]));
    for (const [t, filas] of Object.entries(r.extras)) fs.writeFileSync(path.join(dir, `${t}.csv`), filasACsv(COLUMNAS[t], filas));
    ex.escribir('data/raw/gaia_dr4/cdn_registro', `para los ${r.dr3} Gaia DR3 del registro HSB y de CNS5 (${r.dr4} fuentes de DR4).`
      + ' Escribe `registro/` como el paso `registro` de `descargar_dr4.py`, pero sin las columnas de gaia_source (no se'
      + ' baja): sirve para el enlace DR3 → DR4 y las estrellas no simples, no para distancias.', [
      { archivo: null, nota: '`registro/dr3_neighbourhood.csv.gz`', tabla: 'dr3_neighbourhood', filas: r.vecinos },
      ...NSS.map(t => ({ archivo: null, nota: `\`registro/${t}.csv\``, tabla: t, filas: r.nss[t] })),
      ...Object.entries(r.extras).map(([t, filas]) => ({ archivo: null, nota: `\`registro/${t}.csv\``, tabla: t, filas })),
    ]);
    console.log(`Listo en ${dir}: ${r.vecinos.length} vecinos; ${resumen(r)}`);
  } else if (planetas) {
    const ids = [...new Set(parse(zlib.gunzipSync(fs.readFileSync(CANDIDATOS_PLANETA)).toString('utf8'), { columns: true }).map(f => f.source_id))];
    console.log(`Candidatos a planeta de Gaia DR4: ${ids.length} fuentes`);
    const r = await ex.planetas(ids);
    ex.escribir('data/raw/gaia_dr4/cdn_planetas', `para los ${r.ids} candidatos a planeta de \`gaia_exoplanet_candidates\``
      + ' (órbitas y masas de las tablas de estrellas no simples).', [
      ...NSS_PLANETAS.map(t => ({ archivo: `${t}.csv`, tabla: t, columnas: COLUMNAS[t], filas: r.nss[t] })),
      ...Object.entries(r.extras).map(([t, filas]) => ({ archivo: `${t}.csv`, tabla: t, columnas: COLUMNAS[t], filas })),
    ]);
    console.log(`Listo en ${ex.salida}: ${resumen(r)}`);
  } else {
    const { dr3, soloHip } = idsDeListas();
    console.log(`Listas G-01: ${dr3.length} source_id de Gaia DR3; ${soloHip} órbitas con solo número HIP quedan sin cruce`
      + ' (la tabla de Hipparcos de DR4 no está en el CDN)');
    const r = await ex.extraer(dr3);
    ex.escribir('data/raw/gaia_dr4/cdn_g01', `para las listas de G-01 (${r.dr3} source_id de Gaia DR3, ${r.dr4} fuentes de DR4,`
      + ` ${r.gaia} de ellas en gaia_source). Mismos archivos y columnas que \`descargar_dr4.py descargar\`; sin`
      + ' hipparcos2_best_neighbour, que no está en el CDN.', [
      { archivo: 'dr3_neighbourhood.csv', tabla: 'dr3_neighbourhood', columnas: COLUMNAS_VECINOS, filas: r.vecinos },
      { archivo: null, nota: '(unida a `dr3_neighbourhood.csv`)', tabla: 'gaia_source', filas: { length: r.gaia } },
      ...NSS.map(t => ({ archivo: `${t}.csv`, tabla: t, columnas: COLUMNAS[t], filas: r.nss[t] })),
      ...Object.entries(r.extras).map(([t, filas]) => ({ archivo: `${t}.csv`, tabla: t, columnas: COLUMNAS[t], filas })),
    ]);
    const total = Object.values(ex.cuenta).reduce((s, c) => s + c.bytes, 0);
    console.log(`Listo en ${ex.salida}: ${r.vecinos.length} vecinos, ${r.gaia} con gaia_source; ${(total / 1e9).toFixed(2)} GB pedidos por rango HTTP`);
  }
}
