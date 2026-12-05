// scripts/process_gaia.js
// Lee la descarga cruda de Gaia DR3 (data/raw/gaia/gaia_dr3_1m.csv.gz), descarta las estrellas
// que ya están en stars_15pc.json (AT-HYG y anfitrionas añadidas), se queda con las
// MAX_STARS más brillantes en G y exporta un binario compacto para la capa de fondo.
//
// Distancia = 1000 / paralaje (pc), sin modelos bayesianos (regla D-014).
//
// === Formato de data/processed/gaia-1m.bin (little-endian) ===
// La app no lo baja: scripts/build_estrellas.js lo junta con el catálogo en public/data/estrellas.bin.gz.
// Encabezado, 16 bytes:
//   0  4 bytes  firma ASCII "HGAI"
//   4  uint32   versión del formato (FORMAT_VERSION)
//   8  uint32   N, número de estrellas
//  12  uint32   reservado (0)
// Cuerpo, en bloques para poder leerlo con vistas tipadas sin copiar:
//  16          float32 × 3N   x, y, z intercalados (pc, ecuatorial J2000, Sol en el origen)
//  16 + 12N    uint8 × N      magnitud absoluta G cuantizada
//  16 + 13N    uint8 × N      BP−RP cuantizado
// Total: 16 + 14N bytes. Las estrellas van ordenadas por G aparente (más brillante primero),
// así que los primeros K registros son siempre las K más brillantes del archivo.
//
// Cuantización de la magnitud absoluta G (M = G + 5·log10(paralaje_mas) − 10):
//   byte = round((M − M_MIN) / M_STEP), recortado a 0..255
//   M    = M_MIN + byte · M_STEP          (M_MIN = −12, M_STEP = 0,125 → cubre −12 … +19,875)
// Cuantización de BP−RP:
//   byte = round((BP−RP − C_MIN) / C_STEP), recortado a 0..253 (254 queda para «oculta», ver gaiaCapa.js)
//   BP−RP = C_MIN + byte · C_STEP         (C_MIN = −1, C_STEP = 0,035 → cubre −1 … +7,89)
//   byte = 255 significa «sin color en Gaia».

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { CATALOG_EPOCH, DEG, GAIA_EPOCH, MAS_TO_DEG, estrellasDeHoshi, lowerBound, marcarDuplicados } from './catalog/duplicados_capa.js';

// === CONFIGURACIÓN ===
const RAW_PATH = './data/raw/gaia/gaia_dr3_1m.csv.gz';
const OUTPUT_PATH = './data/processed/gaia-1m.bin';
// source_id de cada estrella dibujada, en el orden del binario (para su número HSB). No se versiona.
const ORDER_PATH = './data/catalog/gaia_capa_orden.txt.gz';
// Qué se hizo con cada fuente (para el registro HSB): dibujada, fuera del millón o duplicado de una
// estrella de Hoshi (por source_id, posición o compañera), con el id de esa estrella. No se versiona.
const SELECTION_PATH = './data/catalog/gaia_1m_seleccion.csv.gz';
// GCNS (Gaia Catalogue of Nearby Stars): se suman a la capa las fuentes fiables que no son estrellas de Hoshi,
// todas, aparte del tope de MAX_STARS del millón. Mismo criterio que el registro HSB.
const GCNS_PATH = './data/raw/gcns/gcns_main.csv.gz';
const GCNS_PROB_MIN = 0.38, GCNS_PARALLAX_SNR_MIN = 10;

const MAX_STARS = 1_000_000;
const FORMAT_VERSION = 1;
const HEADER_BYTES = 16;

// Escalas de cuantización (ver encabezado)
const M_MIN = -12;
const M_STEP = 0.125;
const C_MIN = -1;
const C_STEP = 0.035;
const C_NONE = 255;


// === 1. Estrellas que ya tiene Hoshi (duplicados_capa.js) ===
if (!fs.existsSync(RAW_PATH)) {
  console.error(`❌ Falta ${RAW_PATH}`);
  process.exit(1);
}
let hoshi;
try {
  hoshi = estrellasDeHoshi();
} catch (err) {
  console.error(`❌ ${err.message}`);
  process.exit(1);
}
console.log(`✓ Estrellas en Hoshi: ${hoshi.hoshiStars.length.toLocaleString()}; con source_id de Gaia: ${hoshi.knownSourceIds.size.toLocaleString()}; sin él: ${hoshi.withoutId.length}`);


// === 2. Leer la descarga cruda (CSV comprimido, ordenado por G) ===
// Se lee línea a línea: son ~1,15 millones de filas sin comillas ni comas internas.
const rows = [];
let header = null;
const lines = readline.createInterface({ input: fs.createReadStream(RAW_PATH).pipe(zlib.createGunzip()), crlfDelay: Infinity });
for await (const line of lines) {
  if (!line) continue;
  const f = line.split(',');
  if (!header) {
    header = Object.fromEntries(f.map((name, k) => [name, k]));
    continue;
  }
  rows.push({
    sid: f[header.source_id],
    ra: Number(f[header.ra]),
    dec: Number(f[header.dec]),
    plx: Number(f[header.parallax]),
    pmra: Number(f[header.pmra]) || 0,
    pmdec: Number(f[header.pmdec]) || 0,
    g: Number(f[header.phot_g_mean_mag]),
    bprp: f[header.bp_rp] === '' ? null : Number(f[header.bp_rp]),
    capa: '1m',
  });
}
console.log(`✓ Filas de Gaia leídas: ${rows.length.toLocaleString()}`);

// GCNS: fuentes fiables que no están ya en el millón.
const enMillon = new Set(rows.map(r => r.sid));
let gcnsHeader = null, gcnsRows = 0;
const gcnsLines = readline.createInterface({ input: fs.createReadStream(GCNS_PATH).pipe(zlib.createGunzip()), crlfDelay: Infinity });
for await (const line of gcnsLines) {
  if (!line) continue;
  const f = line.split(',');
  if (!gcnsHeader) { gcnsHeader = Object.fromEntries(f.map((name, k) => [name, k])); continue; }
  const h = gcnsHeader, plx = Number(f[h.parallax]), err = Number(f[h.parallax_error]);
  if (!(Number(f[h.gcns_prob]) >= GCNS_PROB_MIN) || !(err > 0) || plx / err < GCNS_PARALLAX_SNR_MIN || enMillon.has(f[h.source_id])) continue;
  // Un campo vacío no es magnitud 0: sin G la fuente no entra.
  const bp = f[h.phot_bp_mean_mag], rp = f[h.phot_rp_mean_mag], g = f[h.phot_g_mean_mag] === '' ? NaN : Number(f[h.phot_g_mean_mag]);
  if (!Number.isFinite(g)) continue;
  rows.push({ sid: f[h.source_id], ra: Number(f[h.ra]), dec: Number(f[h.dec]), plx, pmra: Number(f[h.pmra]) || 0, pmdec: Number(f[h.pmdec]) || 0,
    g, bprp: bp === '' || rp === '' ? null : Number(bp) - Number(rp), capa: 'gcns' });
  gcnsRows++;
}
console.log(`✓ Filas de GCNS sumadas (fiables, fuera del millón): ${gcnsRows.toLocaleString()}`);


// === 3. Duplicados (duplicados_capa.js): por source_id, por posición y compañeras de binarias ===
const { duplicate, duplicateOf, dupById, dupByPosition, dupByCompanion } = marcarDuplicados(rows, hoshi);
const dupTotal = dupById + dupByPosition + dupByCompanion;
console.log(`✓ Duplicados descartados: ${dupTotal.toLocaleString()} (${dupById.toLocaleString()} por source_id, ${dupByPosition} por posición, ${dupByCompanion} compañeras de binarias)`);


// === 4. Quedarse con las MAX_STARS más brillantes ===
// La descarga viene ordenada por G; se reordena por si acaso, con el source_id como desempate.
const porG = (a, b) => a.g - b.g || (a.sid < b.sid ? -1 : 1);
const kept = rows.filter((r, k) => !duplicate[k] && r.capa === '1m');
kept.sort(porG);
if (kept.length < MAX_STARS) console.warn(`⚠ Solo quedan ${kept.length.toLocaleString()} estrellas (< ${MAX_STARS.toLocaleString()})`);
// El millón más brillante y todas las de GCNS, ordenadas juntas por G.
const keptGcns = rows.filter((r, k) => !duplicate[k] && r.capa === 'gcns');
const stars = [...kept.slice(0, MAX_STARS), ...keptGcns].sort(porG);
const n = stars.length;
console.log(`✓ En la capa: ${MAX_STARS.toLocaleString()} del millón y ${keptGcns.length.toLocaleString()} de GCNS`);


// === 5. Escribir el binario ===
const buffer = Buffer.alloc(HEADER_BYTES + 14 * n);
buffer.write('HGAI', 0, 'ascii');
buffer.writeUInt32LE(FORMAT_VERSION, 4);
buffer.writeUInt32LE(n, 8);
buffer.writeUInt32LE(0, 12);
const posOffset = HEADER_BYTES, magOffset = HEADER_BYTES + 12 * n, colorOffset = HEADER_BYTES + 13 * n;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const distances = new Float64Array(n);
stars.forEach((s, k) => {
  const dist = 1000 / s.plx;
  distances[k] = dist;
  // Posición J2000: se deshace el movimiento propio de 2016,0 a 2000,0 (como en added_hosts.json).
  const dt = CATALOG_EPOCH - GAIA_EPOCH;
  const decDeg = s.dec + s.pmdec * dt * MAS_TO_DEG;
  const raDeg = s.ra + (s.pmra * dt * MAS_TO_DEG) / Math.max(Math.cos(s.dec * DEG), 1e-9);
  // Mismo cálculo que process_stars.js: ecuatorial con el Sol en el origen.
  const ra = raDeg * DEG, dec = decDeg * DEG;
  buffer.writeFloatLE(dist * Math.cos(dec) * Math.cos(ra), posOffset + 12 * k);
  buffer.writeFloatLE(dist * Math.cos(dec) * Math.sin(ra), posOffset + 12 * k + 4);
  buffer.writeFloatLE(dist * Math.sin(dec), posOffset + 12 * k + 8);

  const absMag = s.g + 5 * Math.log10(s.plx) - 10;
  buffer[magOffset + k] = clamp(Math.round((absMag - M_MIN) / M_STEP), 0, 255);
  buffer[colorOffset + k] = s.bprp === null ? C_NONE : clamp(Math.round((s.bprp - C_MIN) / C_STEP), 0, 253);
});

fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
fs.writeFileSync(OUTPUT_PATH, buffer);

const drawn = new Set(stars.map(s => s.sid));
const MOTIVO = ['', 'source_id', 'posicion', 'companera'];
const selection = ['source_id,estado,hoshi_i,capa', ...rows.map((r, k) => (duplicate[k]
  ? `${r.sid},duplicada_${MOTIVO[duplicate[k]]},${duplicateOf[k]},${r.capa}` : `${r.sid},${drawn.has(r.sid) ? 'dibujada' : 'fuera'},,${r.capa}`))].join('\n') + '\n';
fs.writeFileSync(SELECTION_PATH, zlib.gzipSync(selection, { level: 9 }));
fs.writeFileSync(ORDER_PATH, zlib.gzipSync(stars.map(s => s.sid).join('\n') + '\n', { level: 9 }));
const gzipped = zlib.gzipSync(buffer, { level: 9 }).length;
console.log(`✓ Guardado: ${OUTPUT_PATH} (${(buffer.length / 1048576).toFixed(2)} MB; con gzip ${(gzipped / 1048576).toFixed(2)} MB)`);


// === Resumen para verificar ===
const sortedD = Float64Array.from(distances).sort();
const beyondKpc = sortedD.length - lowerBound(sortedD, 1000.0000001);
console.log(`  G de corte: ${stars[n - 1].g.toFixed(3)} (la más brillante, ${stars[0].g.toFixed(3)})`);
console.log(`  Distancias: ${sortedD[0].toFixed(2)} – ${sortedD[n - 1].toFixed(0)} pc; mediana ${sortedD[n >> 1].toFixed(0)} pc`);
console.log(`  A más de 1 kpc: ${beyondKpc.toLocaleString()} (${(100 * beyondKpc / n).toFixed(1)} %)`);
console.log(`  Sin BP−RP: ${stars.filter(s => s.bprp === null).length.toLocaleString()}`);
