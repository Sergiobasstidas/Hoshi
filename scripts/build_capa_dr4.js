// scripts/build_capa_dr4.js
// Estrellas de Gaia DR4 que faltan en la capa de fondo, en bloques que la app pide según dónde está la cámara:
// public/data/capa-dr4/manifiesto.json y bloque-N.bin.gz (formato en src/scene/bloquesCapa.js).
//
// Lee el recorrido de la tabla principal de DR4 (data/raw/gaia_dr4/barrido/compacta, de
// scripts/catalog/barrer_dr4_gaia_source.js) y toma las fuentes a menos de RADIO_PC que pasan la regla de distancias de
// Hoshi (D-014: distancia = 1/paralaje con error ≤ 10 %, RUWE < 1,4 —vacía solo con astrometría de órbita— y G ≥ 4).
// Quita las que ya se dibujan:
//   1. por source_id, las de la capa del millón y GCNS (data/catalog/gaia_1m_seleccion.csv.gz: dibujadas y duplicadas de
//      una estrella de Hoshi), con el source_id de DR4 o con su Gaia DR3 de dr3_neighbourhood (probable_match);
//   2. las que ya son una estrella de Hoshi o una compañera que Hoshi dibuja (duplicados_capa.js, por source_id, por
//      posición contra todas las estrellas de Hoshi y por compañeras de star_systems.json);
//   3. las que están a menos de RADIO_CAPA_ARCSEC de una estrella de la capa con G parecida (DR4 les dio otro source_id).
// Y deja fuera las probables paralajes falsas de las zonas más pobladas del cielo (ver DENSIDAD_POBLADA).
// Posición J2000 (se deshace el movimiento propio desde 2017,5), magnitud absoluta G y BP−RP cuantizados como la capa
// (gaiaCapa.js). Bloques por brillo y por zona (NIVELES_V, árbol k-d); dentro, las celdas de build_estrellas.js.
// Además deja data/catalog/dr4_capa_seleccion.csv.gz (qué se hizo con cada fuente; no se versiona).
//
// Uso: node scripts/build_capa_dr4.js [--radio 200] [--hilos N]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { C_MIN, C_NONE, C_STEP, M_MIN, M_STEP, bpRpDeByte, gMenosV, leerGaia } from '../src/scene/gaiaCapa.js';
import { MANIFIESTO, MANIFIESTO_VERSION, escribirBloque } from '../src/scene/bloquesCapa.js';
import { celdas } from './build_estrellas.js';
import { CATALOG_EPOCH, DEG, GAIA_EPOCH, MAS_TO_DEG, estrellasDeHoshi, lowerBound, marcarDuplicados } from './catalog/duplicados_capa.js';

const COMPACTA = './data/raw/gaia_dr4/barrido/compacta', AVANCE = './data/raw/gaia_dr4/barrido/avance.jsonl';
const VECINOS = './data/raw/gaia_dr4/cdn_registro/registro/dr3_neighbourhood.csv.gz';
const SELECCION_1M = './data/catalog/gaia_1m_seleccion.csv.gz';
const CAPA = './data/processed/gaia-1m.bin', ORDEN = './data/catalog/gaia_capa_orden.txt.gz';
const SALIDA = './public/data/capa-dr4', SELECCION = './data/catalog/dr4_capa_seleccion.csv.gz';

export const RADIO_PC = 200;
export const DR4_EPOCH = 2017.5;
// Bloques: primero por brillo (magnitud absoluta V, la del dibujo) y, dentro de cada nivel, por zona (árbol k-d de hasta
// MAX_POR_BLOQUE estrellas). Así las débiles, que solo se ven de cerca, se piden solo cuando la cámara se acerca.
export const NIVELES_V = [5, 10, Infinity];
export const MAX_POR_BLOQUE = 32768;
// Misma fuente en DR3 (capa) y DR4 con otro source_id: a menos de 1,5″ en J2000 y con G a ±1 magnitud.
const RADIO_CAPA_ARCSEC = 1.5, TOL_G_CAPA = 1;
// Zonas muy pobladas (centro de la galaxia, Nubes de Magallanes): ahí el amontonamiento le da a muchas fuentes débiles
// una paralaje falsa y aparecen como estrellas cercanas que casi no se mueven en el cielo, como las lejanas. Medido con el
// recorrido del 04/12/2026: las de G < 18 tienen la misma densidad en todo el cielo (21–29 por grado² a 100–200 pc), pero
// las de G ≥ 18 a menos de 100 pc pasan de 0,05 por grado² en las regiones con menos de 20 mil fuentes por grado² a 159
// en las de más de 640 mil, y ahí el 82 % se mueve menos de 10 km/s de lado (7 % en el resto del cielo) y el 58 % no
// tiene color. En las regiones de los archivos de DR4 (píxeles HEALPix) con más de DENSIDAD_POBLADA fuentes por grado²
// se dejan fuera las de G ≥ G_DEBIL sin BP−RP, con velocidad tangencial (4,74 · μ / paralaje) menor que VT_MIN_KMS o a
// menos de CERCA_PC (ahí casi todas las débiles nuevas son falsas; en esas regiones se pierden unas 460 reales).
export const DENSIDAD_POBLADA = 40000, G_DEBIL = 18, VT_MIN_KMS = 10, CERCA_PC = 100;
export const velocidadTangencial = (pmra, pmdec, plx) => 4.74047 * Math.hypot(pmra, pmdec) / plx;
export function falsaPorAmontonamiento({ g, bprp, pmra, pmdec, plx }, densidad) {
  return densidad > DENSIDAD_POBLADA && g >= G_DEBIL
    && (bprp === null || velocidadTangencial(pmra, pmdec, plx) < VT_MIN_KMS || 1000 / plx < CERCA_PC);
}
// Región HEALPix de un archivo de DR4 (GaiaSource_<región>_<sector>_<parte>) y su área: el primer carácter es el píxel
// base (0–9, A, B) y cada dígito siguiente baja un nivel.
export const regionDeArchivo = nombre => path.basename(nombre).split('_')[1];
export const areaRegion = region => 41252.96 / (12 * 4 ** (region.length - 1));

// Regla de distancias de Hoshi sobre una fila de la tabla compacta (campos ya separados).
// Columnas: source_id, ra, dec, parallax, parallax_error, pmra, pmdec, ruwe, phot_g_mean_mag, bp_rp, radial_velocity, teff,
// astrometry_origin.
export function pasaRegla(f) {
  const plx = Number(f[3]), err = Number(f[4]);
  if (!(err > 0) || !(plx / err >= 10)) return false;
  if (f[8] === '' || !(Number(f[8]) >= 4)) return false;
  return f[7] === '' ? /orbit/.test(f[12]) : Number(f[7]) < 1.4;
}

// Posición (grados) en la época `epoca` a partir de la de DR4 (2017,5) y su movimiento propio (mas/año; pmra con cos δ).
export function aEpoca(ra, dec, pmra, pmdec, epoca) {
  const dt = epoca - DR4_EPOCH;
  return [ra + (pmra * dt * MAS_TO_DEG) / Math.max(Math.cos(dec * DEG), 1e-9), dec + pmdec * dt * MAS_TO_DEG];
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Árbol k-d: parte `ids` por la mediana del eje más largo de su caja hasta que cada hoja tenga a lo más `max`.
// Devuelve las hojas con sus ids y su caja ajustada ({ ids, min, max }).
export function particionKd(pos, ids, max) {
  const caja = lista => {
    const min = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const k of lista) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], pos[3 * k + a]); mx[a] = Math.max(mx[a], pos[3 * k + a]); }
    return [min, mx];
  };
  const hojas = [], pila = [ids];
  while (pila.length) {
    const lista = pila.pop();
    if (!lista.length) continue;
    const [min, mx] = caja(lista);
    if (lista.length <= max) { hojas.push({ ids: lista, min, max: mx }); continue; }
    const eje = [0, 1, 2].reduce((e, a) => (mx[a] - min[a] > mx[e] - min[e] ? a : e), 0);
    const orden = Array.from(lista).sort((a, b) => pos[3 * a + eje] - pos[3 * b + eje] || a - b);
    const mitad = orden.length >> 1;
    pila.push(Uint32Array.from(orden.slice(mitad)), Uint32Array.from(orden.slice(0, mitad)));
  }
  return hojas;
}
export const byteMagnitud = (g, plx) => clamp(Math.round((g + 5 * Math.log10(plx) - 10 - M_MIN) / M_STEP), 0, 255);
export const byteColor = bpRp => (bpRp === null ? C_NONE : clamp(Math.round((bpRp - C_MIN) / C_STEP), 0, 253));

// --- Hilo de lectura: filtra sus archivos de la tabla compacta y devuelve las filas que pasan ---
function leerArchivos(archivos, plxMin) {
  const filas = [];
  for (const archivo of archivos) {
    const region = regionDeArchivo(archivo);
    const texto = zlib.gunzipSync(fs.readFileSync(archivo)).toString('latin1');
    let inicio = texto.indexOf('\n') + 1;
    while (inicio < texto.length) {
      let fin = texto.indexOf('\n', inicio);
      if (fin < 0) fin = texto.length;
      // Paralaje (cuarto campo) antes de separar la fila entera: casi todas quedan fuera del radio.
      let c = inicio;
      for (let k = 0; k < 3; k++) c = texto.indexOf(',', c) + 1;
      const plx = Number(texto.slice(c, texto.indexOf(',', c)));
      if (plx > plxMin) {
        const linea = texto.slice(inicio, fin);
        if (pasaRegla(linea.split(','))) filas.push(linea + ',' + region);
      }
      inicio = fin + 1;
    }
  }
  return filas;
}

if (!isMainThread) {
  parentPort.postMessage(leerArchivos(workerData.archivos, workerData.plxMin));
}

async function leerCompacta(radio, hilos) {
  const archivos = fs.readdirSync(COMPACTA).filter(f => f.endsWith('.csv.gz')).sort().map(f => path.join(COMPACTA, f));
  if (archivos.length === 0) throw new Error(`Sin archivos en ${COMPACTA}: correr antes npm run dr4:barrer`);
  const partes = Array.from({ length: hilos }, (_, h) => archivos.filter((_, k) => k % hilos === h));
  const resultados = await Promise.all(partes.map(lista => new Promise((ok, mal) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { archivos: lista, plxMin: 1000 / radio } });
    w.once('message', ok);
    w.once('error', mal);
  })));
  return { archivos: archivos.length, filas: resultados.flat() };
}

function lineas(ruta) {
  return zlib.gunzipSync(fs.readFileSync(ruta)).toString('utf8').split('\n').filter(Boolean);
}

if (isMainThread && import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const radio = Number(arg('--radio', RADIO_PC));
  const hilos = Number(arg('--hilos', Math.max(1, Math.min(8, os.availableParallelism() - 2))));
  const t0 = Date.now();

  // --- 1. Fuentes de DR4 dentro del radio que pasan la regla ---
  const { archivos, filas: texto } = await leerCompacta(radio, hilos);
  // Fuentes por grado² de cada región, con las filas de cada archivo del recorrido.
  const filasRegion = new Map();
  for (const l of fs.readFileSync(AVANCE, 'utf8').split('\n')) {
    if (!l) continue;
    const p = JSON.parse(l), region = regionDeArchivo(p.archivo);
    filasRegion.set(region, (filasRegion.get(region) ?? 0) + p.filas);
  }
  const filas = texto.map(l => {
    const f = l.split(',');
    const [ra, dec, plx, pmra, pmdec] = [f[1], f[2], f[3], f[5], f[6]].map(Number);
    return { sid: f[0], ra, dec, plx, pmra: Number.isFinite(pmra) ? pmra : 0, pmdec: Number.isFinite(pmdec) ? pmdec : 0,
      g: Number(f[8]), bprp: f[9] === '' ? null : Number(f[9]), densidad: (filasRegion.get(f[13]) ?? 0) / areaRegion(f[13]) };
  }).sort((a, b) => (a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0));
  console.log(`✓ DR4 a menos de ${radio} pc que pasan la regla: ${filas.length.toLocaleString()} (${archivos} archivos, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);

  // --- 2. Por source_id: capa del millón y GCNS (dibujadas o duplicadas de una estrella de Hoshi) ---
  const estado1m = new Map();
  for (const l of lineas(SELECCION_1M).slice(1)) { const [sid, estado] = l.split(','); estado1m.set(sid, estado); }
  const dr3De = new Map();
  if (fs.existsSync(VECINOS)) {
    const [cab, ...resto] = lineas(VECINOS);
    const c = cab.split(','), kId = c.indexOf('source_id'), kDr3 = c.indexOf('dr3_source_id'), kProb = c.indexOf('probable_match');
    for (const l of resto) { const f = l.split(','); if (f[kProb] === 'true') dr3De.set(f[kId], f[kDr3]); }
  } else console.warn(`⚠ Falta ${VECINOS}: solo se compara el source_id de DR4`);
  const motivo = new Array(filas.length).fill(null), hsbDe = new Array(filas.length).fill('');
  let porCapa = 0;
  filas.forEach((r, k) => {
    r.dr3 = dr3De.get(r.sid);
    const estado = estado1m.get(r.dr3 ?? r.sid) ?? (r.dr3 ? estado1m.get(r.sid) : undefined);
    if (estado && estado !== 'fuera') { motivo[k] = estado === 'dibujada' ? 'capa' : 'capa_' + estado; porCapa++; }
    // Posición en la época de DR3 (2016,0), la que usa duplicados_capa.js.
    [r.ra16, r.dec16] = aEpoca(r.ra, r.dec, r.pmra, r.pmdec, GAIA_EPOCH);
  });
  console.log(`✓ Ya en la capa por source_id (directo o por su Gaia DR3): ${porCapa.toLocaleString()}`);

  // --- 3. Estrellas de Hoshi y compañeras dibujadas (por source_id, posición contra todas y compañeras) ---
  const hoshi = estrellasDeHoshi();
  const quedan = filas.map((_, k) => k).filter(k => !motivo[k]);
  const revisar = quedan.map(k => ({ sid: filas[k].sid, dr3: filas[k].dr3, ra: filas[k].ra16, dec: filas[k].dec16, plx: filas[k].plx, g: filas[k].g, bprp: filas[k].bprp }));
  const dup = marcarDuplicados(revisar, hoshi, { contraTodas: () => true });
  const MOTIVO = ['', 'hoshi_source_id', 'hoshi_posicion', 'hoshi_companera'];
  quedan.forEach((k, j) => { if (dup.duplicate[j]) { motivo[k] = MOTIVO[dup.duplicate[j]]; hsbDe[k] = String(dup.duplicateOf[j]); } });
  console.log(`✓ Ya son una estrella de Hoshi: ${dup.dupById.toLocaleString()} por source_id, ${dup.dupByPosition} por posición, ${dup.dupByCompanion} compañeras dibujadas`);

  // --- 4. Por posición contra la capa (J2000): otro source_id en DR4 para una estrella que ya está ---
  const capa = fs.readFileSync(CAPA);
  const gaia = leerGaia(capa.buffer.slice(capa.byteOffset, capa.byteOffset + capa.byteLength));
  const fuentes = lineas(ORDEN);
  if (fuentes.length !== gaia.n) throw new Error(`gaia_capa_orden: ${fuentes.length} filas para ${gaia.n} estrellas`);
  const capaDec = new Float64Array(gaia.n), capaRa = new Float64Array(gaia.n), capaG = new Float64Array(gaia.n);
  for (let k = 0; k < gaia.n; k++) {
    const [x, y, z] = gaia.posiciones.subarray(3 * k, 3 * k + 3), d = Math.hypot(x, y, z);
    capaRa[k] = ((Math.atan2(y, x) / DEG) + 360) % 360;
    capaDec[k] = Math.asin(z / d) / DEG;
    capaG[k] = M_MIN + gaia.magnitudes[k] * M_STEP + 5 * Math.log10(d) - 5;
  }
  const porDec = Array.from({ length: gaia.n }, (_, k) => k).sort((a, b) => capaDec[a] - capaDec[b]);
  const decs = Float64Array.from(porDec, k => capaDec[k]);
  const radioGrados = RADIO_CAPA_ARCSEC / 3600;
  let porPosicionCapa = 0;
  filas.forEach((r, k) => {
    [r.ra00, r.dec00] = aEpoca(r.ra, r.dec, r.pmra, r.pmdec, CATALOG_EPOCH);
    if (motivo[k]) return;
    for (let j = lowerBound(decs, r.dec00 - radioGrados); j < decs.length && decs[j] <= r.dec00 + radioGrados; j++) {
      const c = porDec[j];
      const dra = (((capaRa[c] - r.ra00 + 540) % 360) - 180) * Math.cos(r.dec00 * DEG);
      if (Math.hypot(dra, capaDec[c] - r.dec00) > radioGrados || Math.abs(capaG[c] - r.g) > TOL_G_CAPA) continue;
      motivo[k] = 'capa_posicion';
      hsbDe[k] = fuentes[c];
      porPosicionCapa++;
      break;
    }
  });
  console.log(`✓ Ya en la capa por posición (otro source_id en DR4): ${porPosicionCapa}`);

  // --- 5. Probables paralajes falsas de las zonas más pobladas ---
  let amontonadas = 0;
  filas.forEach((r, k) => { if (!motivo[k] && falsaPorAmontonamiento(r, r.densidad)) { motivo[k] = 'amontonada'; amontonadas++; } });
  console.log(`✓ Fuera por amontonamiento (G ≥ ${G_DEBIL} sin color, con menos de ${VT_MIN_KMS} km/s de lado o a menos de ${CERCA_PC} pc, en regiones de más de ${DENSIDAD_POBLADA.toLocaleString()} fuentes por grado²): ${amontonadas.toLocaleString()}`);

  // --- 6. Las nuevas: posición J2000, magnitud y color cuantizados ---
  const nuevas = filas.map((_, k) => k).filter(k => !motivo[k]);
  const n = nuevas.length;
  const pos = new Float64Array(3 * n), magnitudes = new Uint8Array(n), colores = new Uint8Array(n);
  nuevas.forEach((k, j) => {
    const r = filas[k], d = 1000 / r.plx, ra = r.ra00 * DEG, dec = r.dec00 * DEG;
    pos[3 * j] = d * Math.cos(dec) * Math.cos(ra);
    pos[3 * j + 1] = d * Math.cos(dec) * Math.sin(ra);
    pos[3 * j + 2] = d * Math.sin(dec);
    magnitudes[j] = byteMagnitud(r.g, r.plx);
    colores[j] = byteColor(r.bprp);
  });
  console.log(`✓ Nuevas para la capa: ${n.toLocaleString()}`);

  // --- 7. Bloques por brillo y por zona; dentro de cada bloque, celdas con la precisión de la capa ---
  const gMenosVDe = Float64Array.from({ length: 256 }, (_, b) => gMenosV(bpRpDeByte(b)));
  const magnitudV = k => M_MIN + magnitudes[k] * M_STEP - gMenosVDe[colores[k]];
  fs.rmSync(SALIDA, { recursive: true, force: true });
  fs.mkdirSync(SALIDA, { recursive: true });
  const bloques = [];
  let bytesTotal = 0, errMax = 0;
  NIVELES_V.forEach((tope, nivel) => {
    const desde = nivel ? NIVELES_V[nivel - 1] : -Infinity;
    const ids = Uint32Array.from(nuevas.keys()).filter(k => magnitudV(k) >= desde && magnitudV(k) < tope);
    for (const hoja of particionKd(pos, ids, MAX_POR_BLOQUE)) {
      const m = hoja.ids.length, sub = new Float64Array(3 * m);
      hoja.ids.forEach((k, j) => sub.set(pos.subarray(3 * k, 3 * k + 3), 3 * j));
      const partes = celdas(sub, m).map(celda => {
        const paso = celda.lado / 65535, q = new Uint16Array(3 * celda.ids.length);
        const mg = new Uint8Array(celda.ids.length), cg = new Uint8Array(celda.ids.length);
        celda.ids.forEach((j, i) => {
          for (let a = 0; a < 3; a++) {
            q[3 * i + a] = clamp(Math.round((sub[3 * j + a] - celda.o[a]) / paso), 0, 65535);
            errMax = Math.max(errMax, Math.abs(celda.o[a] + q[3 * i + a] * paso - sub[3 * j + a]));
          }
          mg[i] = magnitudes[hoja.ids[j]]; cg[i] = colores[hoja.ids[j]];
        });
        return { o: celda.o, lado: celda.lado, q, magnitudes: mg, colores: cg };
      });
      let mMin = Infinity;
      for (const k of hoja.ids) mMin = Math.min(mMin, magnitudV(k));
      const archivo = `bloque-${bloques.length}.bin.gz`;
      const comprimido = zlib.gzipSync(escribirBloque(partes), { level: 9 });
      fs.writeFileSync(path.join(SALIDA, archivo), comprimido);
      bytesTotal += comprimido.length;
      // Caja del bloque con 6 decimales, agrandada lo justo para seguir conteniéndolo.
      const o = hoja.min.map(v => Math.floor(v * 1e6) / 1e6);
      const tam = hoja.max.map((v, a) => Math.ceil((v - o[a]) * 1e6) / 1e6);
      // mMin redondeada hacia abajo: el bloque se pide apenas su estrella más brillante podría verse.
      bloques.push({ archivo, o, tam, n: m, mMin: Math.floor(mMin * 1000) / 1000, bytes: comprimido.length });
    }
  });
  fs.writeFileSync(path.join(SALIDA, MANIFIESTO), JSON.stringify({ version: MANIFIESTO_VERSION, total: n, radioPc: radio, bloques }) + '\n');

  // --- 8. Qué se hizo con cada fuente ---
  const seleccion = ['source_id,dr3_source_id,estado,referencia', ...filas.map((r, k) => `${r.sid},${r.dr3 ?? ''},${motivo[k] ?? 'nueva'},${hsbDe[k]}`)].join('\n') + '\n';
  fs.writeFileSync(SELECCION, zlib.gzipSync(seleccion, { level: 9 }));

  const tamanos = bloques.map(b => b.n).sort((a, b) => a - b);
  console.log(`✓ ${SALIDA}: ${bloques.length} bloques, ${(bytesTotal / 1048576).toFixed(2)} MB con gzip; estrellas por bloque ${tamanos[0]}–${tamanos[tamanos.length - 1]} (mediana ${tamanos[tamanos.length >> 1]}); error máx. de posición ${(errMax * 206264.8).toFixed(1)} UA`);
  console.log(`✓ ${SELECCION}: ${filas.length.toLocaleString()} fuentes; ${((Date.now() - t0) / 1000).toFixed(0)} s en total`);
}
