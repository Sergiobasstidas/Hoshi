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
// Uso: node scripts/catalog/descargar_dr4_cdn.js [--salida data/raw/gaia_dr4] [tabla ...]   (sin tablas: todas)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { asyncBufferFromFile, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

export const CDN = 'https://cdn.gea.esac.esa.int/Gaia/gdr4';
// Lista de archivos (API tipo S3 del mismo almacenamiento; es la que usa la página índice del CDN).
export const LISTADO = 'https://gaia-dr4.eu-1.cdn77-storage.com/';
const AGENTE = 'Hoshi-catalog/1.0 (descarga reproducible; node)';
export const PRODUCTOS = {
  bright_source_astrometry: 'Bright_stars/BrightSourceAstrometry',
  nearest_stars_dynamics: 'Performance_verification/NearestStarsDynamics',
  gaia_exoplanet_candidates: 'Performance_verification/GaiaExoplanetCandidates',
  bh_two_body_orbit: 'Performance_verification/BhTwoBodyOrbit',
  resolved_pair_orbit: 'Performance_verification/ResolvedPairOrbit',
  rv_combined_orbital_solutions: 'Performance_verification/RvCombinedOrbitalSolutions',
  vari_planetary_transit: 'Variability/VariPlanetaryTransit',
};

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

const md5 = buf => crypto.createHash('md5').update(buf).digest('hex');

// Baja un producto entero; devuelve lo que se anota en FUENTES_CDN.md.
export async function bajarProducto(tabla, salida, { cdn = CDN, listado = LISTADO } = {}) {
  const producto = PRODUCTOS[tabla];
  const sumas = leerMd5(await pedir(`${cdn}/${producto}/_MD5SUM.txt`, { texto: true }));
  const prefijo = `Gaia/gdr4/${producto}/data/`;
  const archivos = (await listar(prefijo, listado)).filter(a => a.clave.endsWith('.parquet'));
  if (!archivos.length) throw new Error(`${tabla}: el listado de ${prefijo} no trae archivos`);
  const dir = path.join(salida, 'cdn', tabla);
  let bytes = 0, bajados = 0;
  const filas = [];
  let columnas = null;
  for (const a of archivos) {
    const relativo = a.clave.slice(`Gaia/gdr4/${producto}/`.length); // data/...
    const destino = path.join(dir, relativo);
    const esperado = sumas[relativo];
    if (!esperado) throw new Error(`${tabla}: ${relativo} no está en _MD5SUM.txt`);
    if (!fs.existsSync(destino) || md5(fs.readFileSync(destino)) !== esperado) {
      const datos = await pedir(`${cdn}/${producto}/${relativo}`);
      if (md5(datos) !== esperado) throw new Error(`${tabla}: MD5 distinto en ${relativo}`);
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      fs.writeFileSync(destino + '.tmp', datos);
      fs.renameSync(destino + '.tmp', destino);
      bajados++;
    }
    bytes += fs.statSync(destino).size;
    const leidas = await parquetReadObjects({ file: await asyncBufferFromFile(destino), compressors });
    if (leidas.length && !columnas) columnas = Object.keys(leidas[0]);
    filas.push(...leidas);
  }
  const csv = path.join(salida, 'cdn', `${tabla}.csv.gz`);
  fs.writeFileSync(csv, zlib.gzipSync(filasACsv(columnas ?? [], filas)));
  return { tabla, producto, archivos: archivos.length, bajados, bytes, filas: filas.length, columnas: columnas?.length ?? 0 };
}

export function escribirFuentes(salida, hechos) {
  const ruta = path.join(salida, 'FUENTES_CDN.md');
  const previas = fs.existsSync(ruta) ? Object.fromEntries([...fs.readFileSync(ruta, 'utf8').matchAll(/^\| `([^`]+)` \|.*$/gm)].map(m => [m[1], m[0]])) : {};
  const fecha = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
  for (const h of hechos) {
    previas[h.tabla] = `| \`${h.tabla}\` | \`${CDN}/${h.producto}/\` | ${h.archivos} | ${h.bytes} | ${h.filas} | ${h.columnas} | ${fecha} |`;
  }
  const lineas = [
    '# Fuentes de `data/raw/gaia_dr4/cdn`', '',
    'Gaia DR4 (ESA/Gaia/DPAC, publicada el 2 de diciembre de 2026), tablas bajadas enteras de la copia de archivos de'
    + ' ESA con `node scripts/catalog/descargar_dr4_cdn.js`. Cada Parquet se guarda tal cual en `cdn/<tabla>/data/` y se'
    + ' comprueba con el `_MD5SUM.txt` del producto; `cdn/<tabla>.csv.gz` es la misma tabla en CSV, sin cambiar valores.'
    + ' Licencia: CC BY-SA 3.0 IGO.', '',
    '| Tabla | Producto | Archivos | Bytes | Filas | Columnas | Descarga |', '| --- | --- | ---: | ---: | ---: | ---: | --- |',
    ...Object.keys(previas).sort().map(k => previas[k]), '',
  ];
  fs.writeFileSync(ruta, lineas.join('\n'));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--salida');
  const salida = i >= 0 ? args[i + 1] : './data/raw/gaia_dr4';
  const pedidas = args.filter((a, k) => !a.startsWith('--') && (i < 0 || k !== i + 1));
  const malas = pedidas.filter(t => !PRODUCTOS[t]);
  if (malas.length) {
    console.error(`Tablas desconocidas: ${malas.join(', ')}. Disponibles: ${Object.keys(PRODUCTOS).join(', ')}`);
    process.exit(2);
  }
  const hechos = [];
  for (const tabla of pedidas.length ? pedidas : Object.keys(PRODUCTOS)) {
    const h = await bajarProducto(tabla, salida);
    console.log(`${tabla}: ${h.filas} filas, ${h.columnas} columnas, ${h.archivos} archivos (${h.bajados} bajados ahora)`);
    hechos.push(h);
    escribirFuentes(salida, hechos);
  }
}
