// Estrellas de la capa de fondo en bloques que se piden según dónde está la cámara (public/data/capa-dr4/, lo escribe
// scripts/build_capa_dr4.js con las de Gaia DR4 que no estaban en la capa ni en el catálogo).
//
// manifiesto.json: { version, total, radioPc, bloques: [{ archivo, o: [x0, y0, z0], tam: [dx, dy, dz], n, mMin, bytes }] }
//   o y tam: caja del bloque, esquina y medidas (pc, ecuatorial J2000, Sol en el origen); n: estrellas; mMin: la magnitud
//   absoluta V más brillante del bloque (la que usa el dibujo, M_G − (G − V)); bytes: tamaño del archivo comprimido.
//   Los bloques van por nivel de brillo y, dentro de cada nivel, por zona: las débiles se piden solo de cerca.
//
// Cada bloque (bloque-N.bin.gz, con gzip; la app lo descomprime al bajarlo), little-endian:
//   0   4 bytes        firma ASCII «HBLQ»
//   4   uint32         versión (BLOQUE_VERSION)
//   8   uint32         n, estrellas del bloque
//   12  uint32         c, celdas del bloque
//   16  float64 × 4c   celdas: x0, y0, z0, lado (pc, mismo marco que el manifiesto)
//       uint32 × 2c    primera estrella y cantidad de cada celda
//       uint16 × 3n    posición dentro de su celda: origen + q · lado / 65535
//       uint8 × n      magnitud absoluta G cuantizada (gaiaCapa.js: M_MIN + byte · M_STEP)
//       uint8 × n      BP−RP cuantizado (255 = sin color)
import { M_MIN, M_STEP } from './gaiaCapa.js';

export const BLOQUES_URL = '/data/capa-dr4/';
export const MANIFIESTO = 'manifiesto.json', MANIFIESTO_VERSION = 1;
export const BLOQUE_FIRMA = 'HBLQ';
export const BLOQUE_VERSION = 1;
const CABECERA = 16;

export function largoBloque(n, c) {
  return CABECERA + 40 * c + 8 * n;
}

// Bytes de un bloque a partir de sus celdas ({ o, lado, q (Uint16Array 3m), magnitudes, colores }).
export function escribirBloque(celdas) {
  const n = celdas.reduce((t, c) => t + c.magnitudes.length, 0), c = celdas.length;
  const buffer = new ArrayBuffer(largoBloque(n, c));
  const vista = new DataView(buffer);
  [...BLOQUE_FIRMA].forEach((letra, k) => vista.setUint8(k, letra.charCodeAt(0)));
  vista.setUint32(4, BLOQUE_VERSION, true);
  vista.setUint32(8, n, true);
  vista.setUint32(12, c, true);
  const cajas = new Float64Array(buffer, CABECERA, 4 * c), rangos = new Uint32Array(buffer, CABECERA + 32 * c, 2 * c);
  const q = new Uint16Array(buffer, CABECERA + 40 * c, 3 * n);
  const magnitudes = new Uint8Array(buffer, CABECERA + 40 * c + 6 * n, n), colores = new Uint8Array(buffer, CABECERA + 40 * c + 7 * n, n);
  let primera = 0;
  celdas.forEach((celda, k) => {
    const m = celda.magnitudes.length;
    cajas.set([...celda.o, celda.lado], 4 * k);
    rangos.set([primera, m], 2 * k);
    q.set(celda.q, 3 * primera);
    magnitudes.set(celda.magnitudes, primera);
    colores.set(celda.colores, primera);
    primera += m;
  });
  return new Uint8Array(buffer);
}

// Estrellas de un bloque, con la posición respecto de `origen` (pc; el origen del bloque, para que float32 alcance) y la
// magnitud absoluta G ya descuantizada, como las pide el dibujo de la capa (StarField.jsx).
export function leerBloque(buffer, origen = [0, 0, 0]) {
  const vista = new DataView(buffer);
  const firma = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (firma !== BLOQUE_FIRMA || vista.getUint32(4, true) !== BLOQUE_VERSION) throw new Error(`bloque de la capa: formato inesperado (${firma})`);
  const n = vista.getUint32(8, true), c = vista.getUint32(12, true);
  if (buffer.byteLength !== largoBloque(n, c)) throw new Error(`bloque de la capa: ${buffer.byteLength} bytes para ${n} estrellas y ${c} celdas`);
  const cajas = new Float64Array(buffer, CABECERA, 4 * c), rangos = new Uint32Array(buffer, CABECERA + 32 * c, 2 * c);
  const q = new Uint16Array(buffer, CABECERA + 40 * c, 3 * n);
  const bytesMagnitud = new Uint8Array(buffer, CABECERA + 40 * c + 6 * n, n);
  const posiciones = new Float32Array(3 * n), magnitudes = new Float32Array(n);
  for (let k = 0; k < c; k++) {
    const lado = cajas[4 * k + 3], paso = lado / 65535;
    const ox = cajas[4 * k] - origen[0], oy = cajas[4 * k + 1] - origen[1], oz = cajas[4 * k + 2] - origen[2];
    for (let j = rangos[2 * k]; j < rangos[2 * k] + rangos[2 * k + 1]; j++) {
      posiciones[3 * j] = ox + q[3 * j] * paso;
      posiciones[3 * j + 1] = oy + q[3 * j + 1] * paso;
      posiciones[3 * j + 2] = oz + q[3 * j + 2] * paso;
    }
  }
  for (let j = 0; j < n; j++) magnitudes[j] = M_MIN + bytesMagnitud[j] * M_STEP;
  return { n, posiciones, magnitudes, colores: new Uint8Array(buffer, CABECERA + 40 * c + 7 * n, n).slice() };
}

// === Qué bloques pedir ===
// Con brillo real («A simple vista», «Binoculares») el dibujo todavía muestra, muy tenue, una estrella hasta
// MARGEN_VISIBLE magnitudes más débil que el límite (alpha 0,08 · 10^(−0,4 · 4,2) ≈ 0,0017, el corte de StarField.jsx):
// un bloque hace falta si su estrella más brillante, puesta en el punto del bloque más cercano a la cámara, pasa ese
// límite. En «Mapa» todas se dibujan, así que hace falta todo bloque a menos de RADIO_MAPA_PC de la cámara (más lejos,
// el brillo que se apaga con la distancia a la cámara ya no deja ver estas estrellas).
export const MARGEN_VISIBLE = 4.2;
export const RADIO_MAPA_PC = 1000;

export function distanciaACaja(p, o, tam) {
  let suma = 0;
  for (let a = 0; a < 3; a++) {
    const fuera = Math.max(o[a] - p[a], 0, p[a] - (o[a] + tam[a]));
    suma += fuera * fuera;
  }
  return Math.sqrt(suma);
}

// Distancia (pc) de la cámara al bloque si alguna de sus estrellas se dibujaría desde ahí; Infinity si ninguna.
export function urgenciaBloque(bloque, camara, { fisico, limite }) {
  const d = distanciaACaja(camara, bloque.o, bloque.tam);
  if (!fisico) return d < RADIO_MAPA_PC ? d : Infinity;
  const aparente = bloque.mMin + 5 * Math.log10(Math.max(d, 1e-3) / 10);
  return aparente < limite + MARGEN_VISIBLE ? d : Infinity;
}

// Bloques que se quieren cargados con la cámara en `camara`: los que hacen falta, del más cercano al más lejano, mientras
// quepan en el presupuesto de estrellas (sin tope en computador; en celular quedan los más cercanos).
export function bloquesDeseados(bloques, camara, modo, presupuesto = Infinity) {
  const orden = bloques.map((bloque, k) => [k, urgenciaBloque(bloque, camara, modo)]).filter(([, u]) => u < Infinity)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const deseados = [];
  let total = 0;
  for (const [k] of orden) {
    if (total + bloques[k].n > presupuesto) break;
    deseados.push(k);
    total += bloques[k].n;
  }
  return deseados;
}

// Qué pedir y qué soltar. `cargados` y `enCamino`: conjuntos (o mapas) de índices; `fallidos`: los que no se piden por
// ahora; `libres`: pedidos que se pueden empezar. Se piden los deseados que faltan, en orden; un bloque cargado que ya no
// se desea se conserva mientras haya lugar (volver atrás no lo baja de nuevo) y se suelta, del más lejano al más cercano,
// solo para hacer lugar a uno deseado.
export function planCarga(bloques, camara, modo, { cargados, enCamino, fallidos = new Set(), libres, presupuesto = Infinity }) {
  const deseados = bloquesDeseados(bloques, camara, modo, presupuesto);
  const quiero = new Set(deseados);
  let ocupado = 0;
  for (const k of cargados.keys()) ocupado += bloques[k].n;
  for (const k of enCamino.keys()) ocupado += bloques[k].n;
  const sobrantes = [...cargados.keys()].filter(k => !quiero.has(k))
    .map(k => [k, distanciaACaja(camara, bloques[k].o, bloques[k].tam)]).sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([k]) => k);
  const pedir = [], soltar = [];
  for (const k of deseados) {
    if (pedir.length >= libres) break;
    if (cargados.has(k) || enCamino.has(k) || fallidos.has(k)) continue;
    while (ocupado + bloques[k].n > presupuesto && sobrantes.length) {
      const s = sobrantes.shift();
      soltar.push(s);
      ocupado -= bloques[s].n;
    }
    if (ocupado + bloques[k].n > presupuesto) break;
    pedir.push(k);
    ocupado += bloques[k].n;
  }
  return { pedir, soltar };
}

const esGzip = bytes => bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

// Baja y lee un bloque. Viene con gzip; si el servidor ya lo descomprimió (Content-Encoding), se lee tal cual.
export async function cargarBloque(bloque, { base = BLOQUES_URL, signal } = {}) {
  const respuesta = await fetch(base + bloque.archivo, { signal });
  if (!respuesta.ok) throw new Error(`${base}${bloque.archivo}: ${respuesta.status}`);
  let buffer = await respuesta.arrayBuffer();
  if (esGzip(new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength)))) {
    buffer = await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  return leerBloque(buffer, bloque.o);
}
