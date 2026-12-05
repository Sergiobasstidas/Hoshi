import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  MANIFIESTO, MANIFIESTO_VERSION, MARGEN_VISIBLE, RADIO_MAPA_PC, bloquesDeseados, distanciaACaja, escribirBloque,
  largoBloque, leerBloque, planCarga, urgenciaBloque,
} from '../src/scene/bloquesCapa.js';
import { C_NONE, M_MIN, M_STEP, bpRpDeByte, gMenosV } from '../src/scene/gaiaCapa.js';
import {
  CERCA_PC, DENSIDAD_POBLADA, G_DEBIL, NIVELES_V, RADIO_PC, VT_MIN_KMS, aEpoca, areaRegion, byteColor, byteMagnitud,
  falsaPorAmontonamiento, particionKd, pasaRegla, regionDeArchivo,
} from './build_capa_dr4.js';

const comoBuffer = a => a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength);

test('un bloque escrito se lee igual, con la posición respecto del origen pedido', () => {
  const celdas = [
    { o: [10, 20, 30], lado: 2, q: Uint16Array.from([0, 0, 0, 65535, 32768, 1]), magnitudes: Uint8Array.from([100, 200]), colores: Uint8Array.from([50, C_NONE]) },
    { o: [-5, -5, -5], lado: 1, q: Uint16Array.from([65535, 65535, 65535]), magnitudes: Uint8Array.from([0]), colores: Uint8Array.from([7]) },
  ];
  const bytes = escribirBloque(celdas);
  assert.equal(bytes.byteLength, largoBloque(3, 2));
  const b = leerBloque(comoBuffer(bytes), [10, 20, 30]);
  assert.equal(b.n, 3);
  const esperadas = [0, 0, 0, 2, 20 + 32768 * 2 / 65535 - 20, 2 / 65535, -14, -24, -34];
  esperadas.forEach((v, k) => assert.ok(Math.abs(b.posiciones[k] - v) < 1e-5, `posición ${k}: ${b.posiciones[k]} ≠ ${v}`));
  assert.deepEqual([...b.magnitudes], [M_MIN + 100 * M_STEP, M_MIN + 200 * M_STEP, M_MIN]);
  assert.deepEqual([...b.colores], [50, C_NONE, 7]);
});

test('leerBloque rechaza otra firma o un largo que no calza', () => {
  const bytes = escribirBloque([{ o: [0, 0, 0], lado: 1, q: new Uint16Array(3), magnitudes: new Uint8Array(1), colores: new Uint8Array(1) }]);
  const otraFirma = bytes.slice();
  otraFirma[0] = 'X'.charCodeAt(0);
  assert.throws(() => leerBloque(comoBuffer(otraFirma)), /formato inesperado/);
  const corto = new Uint8Array(bytes.byteLength + 4);
  corto.set(bytes);
  assert.throws(() => leerBloque(comoBuffer(corto)), /bytes para 1 estrellas/);
});

test('distanciaACaja es cero dentro de la caja y la distancia al punto más cercano fuera de ella', () => {
  assert.equal(distanciaACaja([5, 5, 5], [0, 0, 0], [10, 10, 10]), 0);
  assert.equal(distanciaACaja([13, 5, 5], [0, 0, 0], [10, 10, 10]), 3);
  assert.ok(Math.abs(distanciaACaja([-3, -4, 5], [0, 0, 0], [10, 10, 10]) - 5) < 1e-12);
});

const bloque = (x, n = 100, mMin = 10) => ({ o: [x, 0, 0], tam: [10, 10, 10], n, mMin });
const OJO = { fisico: 1, limite: 6 }, MAPA = { fisico: 0, limite: 6 };

test('un bloque hace falta si su estrella más brillante, en su punto más cercano, pasa el límite con el margen', () => {
  // M_V 10 a 10,9 pc da 10,19: pasa el límite 6 + 4,2; a 11,1 pc ya no.
  assert.equal(urgenciaBloque(bloque(10.9), [0, 5, 5], OJO), 10.9);
  assert.equal(urgenciaBloque(bloque(11.1), [0, 5, 5], OJO), Infinity);
  assert.equal(MARGEN_VISIBLE, 4.2);
  // Con binoculares (límite 9) alcanza hasta ~44 pc.
  assert.equal(urgenciaBloque(bloque(40), [0, 5, 5], { fisico: 1, limite: 9 }), 40);
  // En «Mapa» basta con estar a menos de RADIO_MAPA_PC.
  assert.equal(urgenciaBloque(bloque(RADIO_MAPA_PC - 1, 100, 15), [0, 5, 5], MAPA), RADIO_MAPA_PC - 1);
  assert.equal(urgenciaBloque(bloque(RADIO_MAPA_PC + 1), [0, 5, 5], MAPA), Infinity);
});

test('bloquesDeseados ordena por cercanía y se corta al llenar el presupuesto', () => {
  const bloques = [bloque(300, 100, 0), bloque(20, 100, 0), bloque(0, 100, 0), bloque(100, 100, 0)];
  assert.deepEqual(bloquesDeseados(bloques, [5, 5, 5], MAPA), [2, 1, 3, 0]);
  assert.deepEqual(bloquesDeseados(bloques, [5, 5, 5], MAPA, 250), [2, 1]);
  // En «A simple vista» el de 300 pc (M_V 0: se ve hasta ~1.100 pc) también hace falta; uno débil y lejano no.
  assert.deepEqual(bloquesDeseados([...bloques, bloque(300, 100, 12)], [5, 5, 5], OJO), [2, 1, 3, 0]);
});

test('planCarga pide los que faltan en orden, sin repetir los cargados, en camino o que fallaron', () => {
  const bloques = [bloque(0, 100, 0), bloque(20, 100, 0), bloque(40, 100, 0), bloque(60, 100, 0)];
  const plan = planCarga(bloques, [5, 5, 5], MAPA, { cargados: new Set([0]), enCamino: new Set([1]), fallidos: new Set([2]), libres: 2 });
  assert.deepEqual(plan, { pedir: [3], soltar: [] });
  assert.deepEqual(planCarga(bloques, [5, 5, 5], MAPA, { cargados: new Map(), enCamino: new Map(), libres: 2 }).pedir, [0, 1]);
  assert.deepEqual(planCarga(bloques, [5, 5, 5], MAPA, { cargados: new Set(), enCamino: new Set(), libres: 0 }).pedir, []);
});

test('planCarga conserva los que sobran mientras haya lugar y suelta el más lejano solo para hacer lugar', () => {
  const bloques = [bloque(0), bloque(500), bloque(800), bloque(-30)];
  // Cámara en el bloque 0, con 500 y 800 cargados de antes (ya no hacen falta en «A simple vista»).
  const camara = [5, 5, 5];
  const sinTope = planCarga(bloques, camara, OJO, { cargados: new Set([0, 1, 2]), enCamino: new Set(), libres: 2 });
  assert.deepEqual(sinTope, { pedir: [], soltar: [] });
  // Con mMin baja, el bloque −30 hace falta; con tope de 300 estrellas hay que soltar uno: el más lejano (800).
  bloques[3].mMin = 0;
  const conTope = planCarga(bloques, camara, OJO, { cargados: new Set([0, 1, 2]), enCamino: new Set(), libres: 2, presupuesto: 300 });
  assert.deepEqual(conTope, { pedir: [3], soltar: [2] });
});

test('la regla de distancias de Hoshi sobre la tabla compacta de DR4', () => {
  const fila = (plx, err, ruwe, g, origen = '') => ['1', '0', '0', plx, err, '0', '0', ruwe, g, '1', '', '', origen];
  assert.equal(pasaRegla(fila('10', '0.5', '1.1', '12')), true);
  assert.equal(pasaRegla(fila('10', '1.01', '1.1', '12')), false, 'error mayor al 10 %');
  assert.equal(pasaRegla(fila('10', '0.5', '1.5', '12')), false, 'RUWE ≥ 1,4');
  assert.equal(pasaRegla(fila('10', '0.5', '1.1', '3.9')), false, 'G < 4');
  assert.equal(pasaRegla(fila('10', '0.5', '', '12')), false, 'RUWE vacía sin órbita');
  assert.equal(pasaRegla(fila('10', '0.5', '', '12', 'nss_two_body_orbit')), true, 'RUWE vacía con órbita');
});

test('las paralajes falsas por amontonamiento: solo débiles en regiones muy pobladas', () => {
  const debil = { g: G_DEBIL + 1, bprp: 1.5, pmra: 0, pmdec: 2, plx: 8 }; // 125 pc, 1,2 km/s de lado
  assert.equal(falsaPorAmontonamiento(debil, DENSIDAD_POBLADA + 1), true);
  assert.equal(falsaPorAmontonamiento(debil, DENSIDAD_POBLADA - 1), false, 'región poco poblada');
  assert.equal(falsaPorAmontonamiento({ ...debil, g: G_DEBIL - 0.1 }, 1e6), false, 'brillante');
  const rapida = { ...debil, pmra: 300 }; // ~178 km/s de lado
  assert.equal(falsaPorAmontonamiento(rapida, 1e6), false, 'se mueve como una cercana');
  assert.equal(falsaPorAmontonamiento({ ...rapida, bprp: null }, 1e6), true, 'sin color');
  assert.equal(falsaPorAmontonamiento({ ...rapida, plx: 1000 / (CERCA_PC - 1) }, 1e6), true, 'a menos de CERCA_PC');
  assert.equal(VT_MIN_KMS, 10);
  assert.equal(regionDeArchivo('data/x/GaiaSource_B3210_001_0001.csv.gz'), 'B3210');
  assert.ok(Math.abs(areaRegion('0') * 12 - 41252.96) < 1e-6);
  assert.ok(Math.abs(areaRegion('B3') * 48 - 41252.96) < 1e-6);
});

test('aEpoca lleva la posición de DR4 (2017,5) a J2000 con el movimiento propio', () => {
  const [ra, dec] = aEpoca(10, 60, 1000, -2000, 2000);
  // 17,5 años: 17,5 segundos de arco en ascensión recta (dividido por cos 60°) y −35 en declinación.
  assert.ok(Math.abs((ra - 10) * 3600 + 17.5 * 2) < 1e-9);
  assert.ok(Math.abs((dec - 60) * 3600 - 35) < 1e-9);
});

test('cuantización de magnitud absoluta G y color, como en la capa', () => {
  // G 10 a 10 mas (100 pc): M_G = 5.
  assert.equal(M_MIN + byteMagnitud(10, 10) * M_STEP, 5);
  assert.equal(byteColor(null), C_NONE);
  assert.ok(Math.abs(bpRpDeByte(byteColor(1.2)) - 1.2) <= 0.0175 + 1e-12);
  assert.ok(byteColor(99) <= 253, 'nunca 254 (oculta) ni 255 (sin color)');
});

test('particionKd deja hojas de a lo más `max` con su caja ajustada', () => {
  const n = 1000, pos = new Float64Array(3 * n);
  for (let k = 0; k < 3 * n; k++) pos[k] = Math.sin(k * 12.9898) * 43758.5453 % 100;
  const hojas = particionKd(pos, Uint32Array.from({ length: n }, (_, k) => k), 64);
  assert.equal(hojas.reduce((t, h) => t + h.ids.length, 0), n);
  assert.equal(new Set(hojas.flatMap(h => [...h.ids])).size, n);
  for (const h of hojas) {
    assert.ok(h.ids.length <= 64);
    for (const k of h.ids) for (let a = 0; a < 3; a++) assert.ok(pos[3 * k + a] >= h.min[a] && pos[3 * k + a] <= h.max[a]);
  }
});

// Los archivos generados (public/data/capa-dr4, scripts/build_capa_dr4.js), si están.
const SALIDA = 'public/data/capa-dr4';
const hayBloques = fs.existsSync(path.join(SALIDA, MANIFIESTO));
test('los bloques de public/data/capa-dr4 calzan con su manifiesto', { skip: !hayBloques && 'sin public/data/capa-dr4' }, () => {
  const m = JSON.parse(fs.readFileSync(path.join(SALIDA, MANIFIESTO), 'utf8'));
  assert.equal(m.version, MANIFIESTO_VERSION);
  assert.equal(m.radioPc, RADIO_PC);
  assert.equal(m.bloques.reduce((t, b) => t + b.n, 0), m.total);
  const archivos = fs.readdirSync(SALIDA).filter(f => f !== MANIFIESTO).sort();
  assert.deepEqual(archivos, m.bloques.map(b => b.archivo).sort(), 'ningún archivo de más ni de menos');
  let nivelAnterior = 0;
  for (const b of m.bloques) {
    const crudo = fs.readFileSync(path.join(SALIDA, b.archivo));
    assert.equal(crudo.length, b.bytes, b.archivo);
    const d = leerBloque(comoBuffer(zlib.gunzipSync(crudo)), b.o);
    assert.equal(d.n, b.n, b.archivo);
    let mV = Infinity;
    for (let k = 0; k < d.n; k++) {
      const v = d.magnitudes[k] - gMenosV(bpRpDeByte(d.colores[k]));
      mV = Math.min(mV, v);
      for (let a = 0; a < 3; a++) {
        const x = d.posiciones[3 * k + a];
        assert.ok(x >= -1e-3 && x <= b.tam[a] + 1e-3, `${b.archivo}: estrella ${k} fuera de la caja`);
      }
      const r = Math.hypot(b.o[0] + d.posiciones[3 * k], b.o[1] + d.posiciones[3 * k + 1], b.o[2] + d.posiciones[3 * k + 2]);
      assert.ok(r < RADIO_PC + 1e-3, `${b.archivo}: estrella ${k} a ${r} pc`);
      assert.notEqual(d.colores[k], 254, 'ninguna marcada como oculta');
    }
    assert.ok(b.mMin <= mV + 1e-6 && mV - b.mMin < 0.002, `${b.archivo}: mMin ${b.mMin}, la más brillante ${mV}`);
    // Los bloques van por nivel de brillo: el nivel nunca baja.
    const nivel = NIVELES_V.findIndex(t => mV < t);
    assert.ok(nivel >= nivelAnterior, `${b.archivo}: nivel ${nivel} después de ${nivelAnterior}`);
    nivelAnterior = nivel;
  }
});
