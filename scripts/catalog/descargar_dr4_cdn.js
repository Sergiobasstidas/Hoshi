// scripts/catalog/descargar_dr4_cdn.js
// Tablas chicas de Gaia DR4 bajadas enteras de la copia de archivos de ESA (https://cdn.gea.esac.esa.int/Gaia/gdr4/),
// sin pasar por los servicios TAP: las ~50 estrellas más brillantes, tablas de los artículos de verificación de DR4
// (estrellas más cercanas, candidatos a exoplaneta, binarias con agujero negro, órbitas de pares resueltos, órbitas
// combinadas con velocidad radial) y los candidatos a tránsito planetario.
//
// Cada archivo Parquet se guarda tal cual en data/raw/gaia_dr4/cdn/<tabla>/ y se comprueba con el _MD5SUM.txt de
// ESA; si ya está y su MD5 calza, no se vuelve a bajar. Cada tabla se copia además a <tabla>.csv.gz (mismas columnas,
// sin cambiar valores) para leerla como el resto de la descarga. data/raw/gaia_dr4/FUENTES_CDN.md anota producto,
// archivos, bytes, filas y fecha. Licencia de los datos: CC BY-SA 3.0 IGO.
//
// Tablas grandes (GRANDES: las de estrellas no simples, ~12 GB más ~1,6 GB de otras soluciones, la equivalencia
// DR3 → DR4, 29 GB, y las de variabilidad con período, ~1,2 GB): solo se bajan y se comprueban, sin CSV; sirven cuando
// los servicios TAP están saturados. Se bajan solo si se piden por nombre (`nss`, `nss_extra` y `variables` piden cada
// grupo entero).
//
// Uso: node scripts/catalog/descargar_dr4_cdn.js [--salida data/raw/gaia_dr4] [--paralelo 4] [tabla ...]
//      (sin tablas: todas las chicas)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { asyncBufferFromFile, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

export const CDN = 'https://cdn.gea.esac.esa.int/Gaia/gdr4';
// Lista de archivos (API tipo S3 del mismo almacenamiento; es la que usa la página índice del CDN).
export const LISTADO = 'https://gaia-dr4.eu-1.cdn77-storage.com/';
export const AGENTE = 'Hoshi-catalog/1.0 (descarga reproducible; node)';
export const PRODUCTOS = {
  bright_source_astrometry: 'Bright_stars/BrightSourceAstrometry',
  nearest_stars_dynamics: 'Performance_verification/NearestStarsDynamics',
  gaia_exoplanet_candidates: 'Performance_verification/GaiaExoplanetCandidates',
  bh_two_body_orbit: 'Performance_verification/BhTwoBodyOrbit',
  resolved_pair_orbit: 'Performance_verification/ResolvedPairOrbit',
  rv_combined_orbital_solutions: 'Performance_verification/RvCombinedOrbitalSolutions',
  rv_constrained_single_systems: 'Performance_verification/RvConstrainedSingleSystems',
  rv_constrained_multiple_systems: 'Performance_verification/RvConstrainedMultipleSystems',
  vari_planetary_transit: 'Variability/VariPlanetaryTransit',
  nss_two_body_orbit: 'Non-single_stars/NssTwoBodyOrbit',
  nss_two_body_orbit_supp: 'Non-single_stars/NssTwoBodyOrbitSupp',
  nss_resolved_pair: 'Non-single_stars/NssResolvedPair',
  nss_resolved_pair_supp: 'Non-single_stars/NssResolvedPairSupp',
  nss_masses: 'Non-single_stars/NssMasses',
  nss_masses_supp: 'Non-single_stars/NssMassesSupp',
  dr3_neighbourhood: 'Cross_match/Dr3Neighbourhood',
  vari_cepheid: 'Variability/VariCepheid',
  vari_rrlyrae: 'Variability/VariRrlyrae',
  vari_eclipsing_binary: 'Variability/VariEclipsingBinary',
  vari_long_period_variable: 'Variability/VariLongPeriodVariable',
  vari_compact_companion: 'Variability/VariCompactCompanion',
  vari_flaring_star: 'Variability/VariFlaringStar',
  nss_multiple_orbits: 'Non-single_stars/NssMultipleOrbits',
  nss_multiple_orbits_supp: 'Non-single_stars/NssMultipleOrbitsSupp',
  nss_acceleration_astro: 'Non-single_stars/NssAccelerationAstro',
  nss_acceleration_astro_supp: 'Non-single_stars/NssAccelerationAstroSupp',
  nss_non_linear_spectro: 'Non-single_stars/NssNonLinearSpectro',
  nss_vim_fl: 'Non-single_stars/NssVimFl',
  optical_pair: 'Non-single_stars/OpticalPair',
};
export const NSS = ['nss_two_body_orbit', 'nss_two_body_orbit_supp', 'nss_resolved_pair', 'nss_resolved_pair_supp', 'nss_masses', 'nss_masses_supp'];
// Tablas de variabilidad con período y amplitud (~1,2 GB). Las de rotación (28 GB) y la clasificación (34 GB) no.
export const VARIABLES = ['vari_cepheid', 'vari_rrlyrae', 'vari_eclipsing_binary', 'vari_long_period_variable', 'vari_compact_companion', 'vari_flaring_star'];
// Otras soluciones de estrellas no simples (~1,6 GB): dos órbitas (triples), aceleración sin órbita, tendencia de
// velocidad radial, movimiento por variabilidad y pares solo aparentes.
export const NSS_EXTRA = ['nss_multiple_orbits', 'nss_multiple_orbits_supp', 'nss_acceleration_astro', 'nss_acceleration_astro_supp',
  'nss_non_linear_spectro', 'nss_vim_fl', 'optical_pair'];
export const GRANDES = new Set([...NSS, ...NSS_EXTRA, 'dr3_neighbourhood', ...VARIABLES]);
const GRUPOS = { nss: NSS, nss_extra: NSS_EXTRA, variables: VARIABLES };

// Claves y tamaños de un listado S3 (XML), y la clave desde la que sigue si viene cortado.
export function leerListado(xml) {
  const archivos = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, c]) => ({
    clave: c.match(/<Key>([^<]*)<\/Key>/)[1], bytes: Number(c.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0),
  }));
  const cortado = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  return { archivos, sigue: cortado && archivos.length ? archivos.at(-1).clave : null };
}

// { 'data/x.parquet': md5 } de un _MD5SUM.txt de ESA («md5  ./data/x.parquet»).
export function leerMd5(texto) {
  const out = {};
  for (const linea of texto.split('\n')) {
    const m = linea.trim().match(/^([0-9a-f]{32})\s+\.?\/?(.+)$/i);
    if (m) out[m[2]] = m[1].toLowerCase();
  }
  return out;
}

// Valor de Parquet como texto: enteros grandes sin redondear, listas y objetos en JSON, fechas en ISO.
export function valor(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));
  return String(v);
}
const celdaCsv = v => {
  const s = valor(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const filasACsv = (columnas, filas) => [columnas.join(','), ...filas.map(f => columnas.map(c => celdaCsv(f[c])).join(','))].join('\n') + '\n';

async function pedir(url, { texto = false, intentos = 4 } = {}) {
  let ultimo;
  for (let i = 0; i < intentos; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': AGENTE }, signal: AbortSignal.timeout(600000) });
      if (r.ok) return texto ? r.text() : Buffer.from(await r.arrayBuffer());
      ultimo = new Error(`${url}: HTTP ${r.status}`);
      if (r.status < 500 && r.status !== 429) break;
    } catch (err) {
      ultimo = err;
    }
    await new Promise(ok => setTimeout(ok, 5000 * (i + 1)));
  }
  throw ultimo;
}

async function listar(prefijo, base = LISTADO) {
  const archivos = [];
  let desde = null;
  do {
    const url = `${base}?prefix=${encodeURIComponent(prefijo)}${desde ? `&marker=${encodeURIComponent(desde)}` : ''}`;
    const { archivos: parte, sigue } = leerListado(await pedir(url, { texto: true }));
    archivos.push(...parte);
    desde = sigue;
  } while (desde);
  return archivos;
}

// MD5 de un archivo sin cargarlo entero en memoria.
async function md5Archivo(ruta) {
  const h = crypto.createHash('md5');
  for await (const trozo of fs.createReadStream(ruta)) h.update(trozo);
  return h.digest('hex');
}

// Baja un archivo a disco por partes, calculando su MD5 al paso; solo queda con su nombre si el MD5 calza.
async function bajarArchivo(url, destino, esperado, intentos = 4) {
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  let ultimo;
  for (let i = 0; i < intentos; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': AGENTE }, signal: AbortSignal.timeout(1800000) });
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      const h = crypto.createHash('md5');
      await pipeline(Readable.fromWeb(r.body), async function* (fuente) {
        for await (const trozo of fuente) {
          h.update(trozo);
          yield trozo;
        }
      }, fs.createWriteStream(destino + '.tmp'));
      if (h.digest('hex') !== esperado) throw new Error(`MD5 distinto en ${url}`);
      fs.renameSync(destino + '.tmp', destino);
      return;
    } catch (err) {
      ultimo = err;
    }
    await new Promise(ok => setTimeout(ok, 5000 * (i + 1)));
  }
  throw ultimo;
}

// Corre fn sobre cada elemento con a lo más n a la vez.
export async function enParalelo(elementos, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, elementos.length)) }, async () => {
    while (i < elementos.length) await fn(elementos[i++]);
  }));
}

// Baja un producto entero; devuelve lo que se anota en FUENTES_CDN.md.
export async function bajarProducto(tabla, salida, { cdn = CDN, listado = LISTADO, paralelo = 4, avisar = () => {} } = {}) {
  const producto = PRODUCTOS[tabla];
  const sumas = leerMd5(await pedir(`${cdn}/${producto}/_MD5SUM.txt`, { texto: true }));
  const prefijo = `Gaia/gdr4/${producto}/data/`;
  const archivos = (await listar(prefijo, listado)).filter(a => a.clave.endsWith('.parquet'));
  if (!archivos.length) throw new Error(`${tabla}: el listado de ${prefijo} no trae archivos`);
  const dir = path.join(salida, 'cdn', tabla);
  const rutas = archivos.map(a => {
    const relativo = a.clave.slice(`Gaia/gdr4/${producto}/`.length); // data/...
    if (!sumas[relativo]) throw new Error(`${tabla}: ${relativo} no está en _MD5SUM.txt`);
    return { relativo, destino: path.join(dir, relativo), esperado: sumas[relativo] };
  });
  let bajados = 0, listos = 0;
  await enParalelo(rutas, paralelo, async a => {
    if (!fs.existsSync(a.destino) || await md5Archivo(a.destino) !== a.esperado) {
      await bajarArchivo(`${cdn}/${producto}/${a.relativo}`, a.destino, a.esperado);
      bajados++;
    }
    if (++listos % 100 === 0) avisar(`${tabla}: ${listos}/${rutas.length} archivos`);
  });
  const bytes = rutas.reduce((s, a) => s + fs.statSync(a.destino).size, 0);
  const hecho = { tabla, producto, archivos: rutas.length, bajados, bytes, filas: null, columnas: null };
  if (GRANDES.has(tabla)) return hecho;
  const filas = [];
  let columnas = null;
  for (const a of rutas) {
    const leidas = await parquetReadObjects({ file: await asyncBufferFromFile(a.destino), compressors });
    if (leidas.length && !columnas) columnas = Object.keys(leidas[0]);
    filas.push(...leidas);
  }
  fs.writeFileSync(path.join(salida, 'cdn', `${tabla}.csv.gz`), zlib.gzipSync(filasACsv(columnas ?? [], filas)));
  return { ...hecho, filas: filas.length, columnas: columnas?.length ?? 0 };
}

export function escribirFuentes(salida, hechos) {
  const ruta = path.join(salida, 'FUENTES_CDN.md');
  const previas = fs.existsSync(ruta) ? Object.fromEntries([...fs.readFileSync(ruta, 'utf8').matchAll(/^\| `([^`]+)` \|.*$/gm)].map(m => [m[1], m[0]])) : {};
  const fecha = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
  for (const h of hechos) {
    previas[h.tabla] = `| \`${h.tabla}\` | \`${CDN}/${h.producto}/\` | ${h.archivos} | ${h.bytes} | ${h.filas ?? '—'} | ${h.columnas ?? '—'} | ${fecha} |`;
  }
  const lineas = [
    '# Fuentes de `data/raw/gaia_dr4/cdn`', '',
    'Gaia DR4 (ESA/Gaia/DPAC, publicada el 2 de diciembre de 2026), tablas bajadas enteras de la copia de archivos de'
    + ' ESA con `node scripts/catalog/descargar_dr4_cdn.js`. Cada Parquet se guarda tal cual en `cdn/<tabla>/data/` y se'
    + ' comprueba con el `_MD5SUM.txt` del producto; `cdn/<tabla>.csv.gz` es la misma tabla en CSV, sin cambiar valores'
    + ' (las tablas grandes, con filas y columnas «—», quedan solo en Parquet).'
    + ' Licencia: CC BY-SA 3.0 IGO.', '',
    '| Tabla | Producto | Archivos | Bytes | Filas | Columnas | Descarga |', '| --- | --- | ---: | ---: | ---: | ---: | --- |',
    ...Object.keys(previas).sort().map(k => previas[k]), '',
  ];
  fs.writeFileSync(ruta, lineas.join('\n'));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opcion = (nombre, defecto) => (args.includes(nombre) ? args[args.indexOf(nombre) + 1] : defecto);
  const salida = opcion('--salida', './data/raw/gaia_dr4'), paralelo = Number(opcion('--paralelo', 4));
  const valores = new Set(['--salida', '--paralelo'].filter(o => args.includes(o)).map(o => args.indexOf(o) + 1));
  const pedidas = args.filter((a, k) => !a.startsWith('--') && !valores.has(k)).flatMap(t => (Object.hasOwn(GRUPOS, t) ? GRUPOS[t] : [t]));
  const malas = pedidas.filter(t => !PRODUCTOS[t]);
  if (malas.length) {
    console.error(`Tablas desconocidas: ${malas.join(', ')}. Disponibles: ${Object.keys(PRODUCTOS).join(', ')}`);
    process.exit(2);
  }
  const hechos = [];
  for (const tabla of pedidas.length ? pedidas : Object.keys(PRODUCTOS).filter(t => !GRANDES.has(t))) {
    const h = await bajarProducto(tabla, salida, { paralelo, avisar: m => console.log(m) });
    const detalle = h.filas === null ? 'solo Parquet' : `${h.filas} filas, ${h.columnas} columnas`;
    console.log(`${tabla}: ${detalle}, ${h.archivos} archivos (${h.bajados} bajados ahora, ${(h.bytes / 1e9).toFixed(2)} GB)`);
    hechos.push(h);
    escribirFuentes(salida, hechos);
  }
}
