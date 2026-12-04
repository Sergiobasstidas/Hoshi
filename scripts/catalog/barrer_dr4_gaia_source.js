// scripts/catalog/barrer_dr4_gaia_source.js
// Recorre la tabla principal de Gaia DR4 (GaiaSource, 2.813 archivos Parquet, 581 GB) sin guardarla: de cada archivo
// se piden por rango HTTP solo los trozos de las columnas que usa Hoshi (las de COLUMNAS.gaia_source, cerca de 28 % del
// archivo), se escribe lo útil y el resto se descarta. En el disco nunca queda la tabla.
//
// Por cada archivo escribe en <salida> (data/raw/gaia_dr4/barrido por omisión):
//   registro/<archivo>.csv.gz  todas las columnas de las fuentes que son vecinas DR4 de un Gaia DR3 del registro HSB o
//                              de CNS5 (de cdn_registro/registro/dr3_neighbourhood.csv.gz), para revisar distancias.
//   compacta/<archivo>.csv.gz  columnas básicas de cada fuente con paralaje/error ≥ 5 (posible capa de fondo).
//   avance.jsonl               una línea por archivo terminado, con sus conteos: al volver a correrlo sigue donde quedó.
//
// Uso: node scripts/catalog/barrer_dr4_gaia_source.js [--salida DIR] [--paralelo 6] [--pedidos 24] [--limite N]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parquetMetadataAsync, parquetSchema, parquetScan } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { AGENTE, CDN, enParalelo, filasACsv } from './descargar_dr4_cdn.js';
import { COLUMNAS, GAIA_SOURCE, bufferRemoto, leerTamanos, limitador } from './extraer_dr4_cdn.js';

export const COMPACTAS = ['source_id', 'ra', 'dec', 'parallax', 'parallax_error', 'pmra', 'pmdec', 'ruwe',
  'phot_g_mean_mag', 'bp_rp', 'radial_velocity', 'teff', 'astrometry_origin'];
export const POE_COMPACTA = 5;
// Cortes de distancia (pc) para contar las fuentes con paralaje/error ≥ 10.
export const CORTES_PC = [100, 500, 1000, 3000, 10000];

// Conteos de un archivo. `poe10_regla` aplica la regla de distancias de Hoshi (error ≤ 10 %, RUWE < 1,4 o RUWE
// vacía con astrometría de órbita, G ≥ 4).
export function contar(col, n) {
  const c = { filas: n, con_paralaje: 0, poe5: 0, poe10: 0, poe10_regla: 0, con_rv: 0, poe10_pc: CORTES_PC.map(() => 0) };
  c.poe10_pc.push(0);
  for (let i = 0; i < n; i++) {
    const plx = col.parallax[i], err = col.parallax_error[i];
    if (col.radial_velocity[i] !== null && col.radial_velocity[i] !== undefined) c.con_rv++;
    if (plx === null || plx === undefined || !(err > 0)) continue;
    c.con_paralaje++;
    const poe = plx / err;
    if (poe >= 5) c.poe5++;
    if (poe < 10) continue;
    c.poe10++;
    const d = 1000 / plx;
    let k = CORTES_PC.findIndex(x => d < x);
    if (k < 0) k = CORTES_PC.length;
    c.poe10_pc[k]++;
    const ruwe = col.ruwe[i], g = col.phot_g_mean_mag[i];
    const orbita = /orbit/.test(col.astrometry_origin[i] ?? '');
    const ruweOk = ruwe === null || ruwe === undefined ? orbita : ruwe < 1.4;
    if (ruweOk && !(g < 4)) c.poe10_regla++;
  }
  return c;
}

export function sumar(conteos) {
  const t = { archivos: conteos.length, filas: 0, con_paralaje: 0, poe5: 0, poe10: 0, poe10_regla: 0, con_rv: 0, poe10_pc: [] };
  for (const c of conteos) {
    for (const k of ['filas', 'con_paralaje', 'poe5', 'poe10', 'poe10_regla', 'con_rv']) t[k] += c[k];
    c.poe10_pc.forEach((v, i) => { t.poe10_pc[i] = (t.poe10_pc[i] ?? 0) + v; });
  }
  return t;
}

function idsRegistroDr4(ruta) {
  const texto = zlib.gunzipSync(fs.readFileSync(ruta)).toString('utf8').split('\n');
  const k = texto[0].split(',').indexOf('source_id');
  return new Set(texto.slice(1).filter(Boolean).map(l => l.split(',')[k]));
}

// Decimales con que se guardan las columnas básicas (de sobra para la precisión de Gaia; achica el archivo a la mitad).
export const DECIMALES = { ra: 7, dec: 7, parallax: 4, parallax_error: 4, pmra: 3, pmdec: 3, ruwe: 3,
  phot_g_mean_mag: 4, bp_rp: 4, radial_velocity: 2, teff: 0 };
export function redondear(fila) {
  const f = { ...fila };
  for (const [c, d] of Object.entries(DECIMALES)) if (typeof f[c] === 'number' && Number.isFinite(f[c])) f[c] = Number(f[c].toFixed(d));
  return f;
}

const nombre = relativo => path.basename(relativo, '.parquet');
const gz = (ruta, texto) => {
  fs.writeFileSync(ruta + '.tmp', zlib.gzipSync(texto));
  fs.renameSync(ruta + '.tmp', ruta);
};

async function barrerArchivo(a, { registro, salida, turno, cuenta }) {
  const file = bufferRemoto(`${CDN}/${GAIA_SOURCE}/${a.relativo}`, a.bytes, { turno, cuenta });
  const metadata = await parquetMetadataAsync(file, { initialFetchSize: 1 << 16 });
  const hay = new Set(parquetSchema(metadata).children.map(c => c.element.name));
  const columnas = COLUMNAS.gaia_source.filter(c => hay.has(c));
  const scan = await parquetScan({ file, metadata, columns: columnas, compressors });
  const filasReg = [], filasComp = [], conteos = [];
  for (const { rowStart, rowEnd } of scan.ranges) {
    const n = rowEnd - rowStart;
    const datos = await Promise.all(columnas.map(column => scan.readColumn({ column, rowStart, rowEnd })));
    const col = Object.fromEntries(columnas.map((c, k) => [c, datos[k]]));
    for (const c of ['radial_velocity', 'teff', 'ruwe', 'astrometry_origin', 'bp_rp']) col[c] ??= [];
    conteos.push(contar(col, n));
    for (let i = 0; i < n; i++) {
      const id = String(col.source_id[i]);
      const enReg = registro.has(id);
      const poe = col.parallax[i] / col.parallax_error[i];
      if (!enReg && !(poe >= POE_COMPACTA)) continue;
      const fila = Object.fromEntries(columnas.map(c => [c, col[c][i]]));
      if (enReg) filasReg.push(fila);
      if (poe >= POE_COMPACTA) filasComp.push(redondear(fila));
    }
  }
  const base = nombre(a.relativo);
  gz(path.join(salida, 'registro', base + '.csv.gz'), filasACsv(columnas, filasReg));
  gz(path.join(salida, 'compacta', base + '.csv.gz'), filasACsv(COMPACTAS.filter(c => hay.has(c)), filasComp));
  return { ...sumar(conteos), archivos: undefined, registro: filasReg.length, compacta: filasComp.length };
}

export async function barrer({ salida = 'data/raw/gaia_dr4/barrido', paralelo = 6, pedidos = 24, limite = Infinity,
  vecinos = 'data/raw/gaia_dr4/cdn_registro/registro/dr3_neighbourhood.csv.gz', avisar = console.log } = {}) {
  for (const d of ['registro', 'compacta']) fs.mkdirSync(path.join(salida, d), { recursive: true });
  const registro = idsRegistroDr4(vecinos);
  const r = await fetch(`${CDN}/${GAIA_SOURCE}/_data_file_sizes.txt`, { headers: { 'User-Agent': AGENTE } });
  const lista = leerTamanos(await r.text());
  const rutaAvance = path.join(salida, 'avance.jsonl');
  const hechos = new Map();
  if (fs.existsSync(rutaAvance)) {
    for (const l of fs.readFileSync(rutaAvance, 'utf8').split('\n')) {
      try { const p = JSON.parse(l); hechos.set(p.archivo, p); } catch { /* línea cortada */ }
    }
  }
  const pendientes = lista.filter(a => !hechos.has(a.relativo)).slice(0, limite);
  const cuenta = { pedidos: 0, bytes: 0 };
  const turno = limitador(pedidos);
  const inicio = Date.now();
  let listos = 0;
  avisar(`GaiaSource: ${lista.length} archivos (${(lista.reduce((s, a) => s + a.bytes, 0) / 1e9).toFixed(0)} GB); hechos ${hechos.size}, pendientes ${pendientes.length}; registro: ${registro.size} fuentes DR4`);
  await enParalelo(pendientes, paralelo, async a => {
    let c;
    for (let intento = 1; ; intento++) {
      try {
        c = await barrerArchivo(a, { registro, salida, turno, cuenta });
        break;
      } catch (err) {
        if (intento >= 4) throw err;
        avisar(`  ${a.relativo}: ${err.message}; reintento ${intento}`);
        await new Promise(ok => setTimeout(ok, 30000 * intento));
      }
    }
    const linea = { archivo: a.relativo, bytes: a.bytes, ...c };
    fs.appendFileSync(rutaAvance, JSON.stringify(linea) + '\n');
    hechos.set(a.relativo, linea);
    listos++;
    if (listos % 10 === 0) {
      const horas = (Date.now() - inicio) / 3.6e6;
      const mbps = cuenta.bytes / 1e6 / ((Date.now() - inicio) / 1000);
      const resta = (pendientes.length - listos) / (listos / horas);
      avisar(`${hechos.size}/${lista.length} archivos; ${(cuenta.bytes / 1e9).toFixed(1)} GB pedidos (${mbps.toFixed(1)} MB/s); faltan ~${resta.toFixed(1)} h`);
    }
  });
  const total = sumar([...hechos.values()]);
  fs.writeFileSync(path.join(salida, 'resumen.json'), JSON.stringify({ ...total, archivos_lista: lista.length,
    registro: [...hechos.values()].reduce((s, h) => s + h.registro, 0), compacta: [...hechos.values()].reduce((s, h) => s + h.compacta, 0),
    cortes_pc: CORTES_PC, fecha: new Date().toISOString() }, null, 1));
  avisar(`Listo: ${hechos.size}/${lista.length} archivos; ${total.filas} fuentes, ${total.poe10} con paralaje/error ≥ 10 (${total.poe10_regla} pasan la regla de Hoshi)`);
  return total;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  barrer({ salida: arg('--salida', undefined), paralelo: Number(arg('--paralelo', 6)), pedidos: Number(arg('--pedidos', 24)),
    limite: Number(arg('--limite', Infinity)) }).catch(err => { console.error(err); process.exit(1); });
}
