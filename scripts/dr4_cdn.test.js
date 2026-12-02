import test from 'node:test';
import assert from 'node:assert/strict';
import { leerListado, leerMd5, valor, filasACsv, PRODUCTOS, GRANDES, NSS, enParalelo } from './catalog/descargar_dr4_cdn.js';
import { cercanas, paresConOrbita, agujerosNegros, resumirVerificacion } from './catalog/revision_dr4_verificacion.js';

// Tablas chicas de Gaia DR4 bajadas de la copia de archivos de ESA y su cruce con Hoshi. Datos inventados.

test('Listado del CDN: claves, tamaños y continuación', () => {
  const xml = '<ListBucketResult><IsTruncated>true</IsTruncated>'
    + '<Contents><Key>Gaia/gdr4/X/data/a.parquet</Key><Size>10</Size></Contents>'
    + '<Contents><Key>Gaia/gdr4/X/data/b.parquet</Key><Size>20</Size></Contents></ListBucketResult>';
  assert.deepEqual(leerListado(xml), { archivos: [{ clave: 'Gaia/gdr4/X/data/a.parquet', bytes: 10 }, { clave: 'Gaia/gdr4/X/data/b.parquet', bytes: 20 }], sigue: 'Gaia/gdr4/X/data/b.parquet' });
  assert.equal(leerListado(xml.replace('true', 'false')).sigue, null);
  assert.deepEqual(leerMd5('1a6477e3db5dc2392c6154ec4b564ed2  ./data/region=000/x.parquet\n'), { 'data/region=000/x.parquet': '1a6477e3db5dc2392c6154ec4b564ed2' });
  assert.ok(Object.values(PRODUCTOS).every(p => /^[A-Z][\w-]+\/[A-Z]\w+$/.test(p)));
});

test('Tablas grandes: solo por nombre y de a varias a la vez', async () => {
  assert.ok(NSS.every(t => PRODUCTOS[t] && GRANDES.has(t)));
  assert.ok(GRANDES.has('dr3_neighbourhood') && !GRANDES.has('bright_source_astrometry'));
  let activas = 0, maximo = 0;
  const hechas = [];
  await enParalelo([1, 2, 3, 4, 5, 6, 7], 3, async x => {
    maximo = Math.max(maximo, ++activas);
    await new Promise(ok => setTimeout(ok, 5));
    hechas.push(x);
    activas--;
  });
  assert.equal(maximo, 3);
  assert.deepEqual(hechas.sort(), [1, 2, 3, 4, 5, 6, 7]);
});

test('Parquet a CSV sin perder enteros grandes ni romper listas', () => {
  assert.equal(valor(5853498713190525696n), '5853498713190525696');
  assert.equal(valor(null), '');
  assert.equal(valor([1n, 2n]), '["1","2"]');
  assert.equal(filasACsv(['a', 'b'], [{ a: 1.5, b: 'x, y' }, { a: null, b: [1, 2] }]), 'a,b\n1.5,"x, y"\n,"[1,2]"\n');
});

const ESTRELLAS = [{ i: 10, n: 'Cercana', x: 0, y: 5, z: 0, d: 5, m: 10 }, { i: 11, n: 'Otra', x: 5, y: 0, z: 0, d: 5, m: 12 }];
const REGISTRO = [{ hsb: '10', gaia_dr3: '111', estado: 'activa' }, { hsb: '11', gaia_dr3: '', estado: 'activa' }];
const FUENTES = new Map([['10', { fuente_d: 'Gaia DR3' }], ['11', { fuente_d: 'Hipparcos (van Leeuwen 2007)' }]]);

test('Más cercanas: distancia solo si los tres modelos calzan; enlace por Gaia o por posición', () => {
  const fila = (id, dr3, modelo, d, ra, dec) => ({ source_id: id, dr3_source_id: dr3, model_type: modelo, distance_pc: String(d), ref_epoch: '2017.5', ra: String(ra), dec: String(dec), pmra: '0', pmdec: '0', common_name: `E${id}`, rv_spect: '12' });
  const filas = [
    ...['lin', 'acc', 'jrk'].map(m => fila('111', '111', m, 5.02, 90, 0)), // calzan: 0,4 % de cambio
    ...[['lin', 5.0], ['acc', 5.5], ['jrk', 6]].map(([m, d]) => fila('222', '', m, d, 0, 0)), // no calzan; por posición
    ...['lin', 'acc', 'jrk'].map(m => fila('333', '', m, 7, 200, 40)), // no está en Hoshi
    ...['lin', 'acc', 'jrk'].map(m => fila('444', '', m, 5.1, 0, 30 / 3600)), // a 30″ de «Otra», misma distancia
    ...['lin', 'acc', 'jrk'].map(m => fila('555', '', m, 9, 0, 30 / 3600)), // a 30″ pero a otra distancia
  ];
  const out = cercanas(filas, { registro: REGISTRO, fuentes: FUENTES, estrellas: ESTRELLAS });
  const de = id => out.find(f => f.source_id === id);
  assert.equal(de('111').hsb, 10);
  assert.equal(de('111').enlace, 'Gaia DR3');
  assert.equal(de('111').cambio_d, 0.004);
  assert.equal(de('222').hsb, 11);
  assert.equal(de('222').enlace, 'posición');
  assert.equal(de('222').d_dr4, '');
  assert.equal(de('333').hsb, '');
  assert.equal(de('444').hsb, 11);
  assert.equal(de('555').hsb, '');
  const r = resumirVerificacion({ cerc: out, pares: [], exo: [], bh: [], brillantes: [] });
  assert.deepEqual(r.cercanas.en_hoshi, { 'Gaia DR3': 1, 'posición': 2, 'no está en Hoshi': 2 });
  assert.equal(r.cercanas.modelos_calzan, 4);
});

test('Órbitas de pares: calza con ORB6 solo si período y semieje coinciden', () => {
  const binarias = [{ wds: 'W1', par: 'P1', primaria_gaia_dr3: '111', companera_gaia_dr3: '', p_dias: '1000', a_arcsec: '0.5', e: '0.3' }];
  const orbita = { source_id: '111', source_id_secondary: '999', period: '1050', semi_major_axis: '520', eccentricity: '0.31', mass_primary: '1.1', mass_secondary: '0.7', mass_ratio: '0.64', flag: '' };
  const [a] = paresConOrbita([orbita], binarias, REGISTRO);
  assert.equal(a.veredicto, 'calza con ORB6: DR4 reparte las masas');
  assert.equal(a.hsb, '10');
  const [b] = paresConOrbita([{ ...orbita, period: '2000' }], binarias, REGISTRO);
  assert.equal(b.veredicto, 'otra órbita que la de ORB6');
  const [c] = paresConOrbita([{ ...orbita, source_id: '555' }], binarias, REGISTRO);
  assert.equal(c.veredicto, 'no está en Hoshi');
  // Sin Gaia en el registro: por posición. «Otra» (HSB 11) está a 5 pc en RA 0°, Dec 0°.
  const lejos = { ...orbita, source_id: '555', ref_epoch: '2017.5', ra: '0', dec: String(3 / 3600), pmra: '0', pmdec: '0', parallax: '200' };
  const [d] = paresConOrbita([lejos], binarias, REGISTRO, ESTRELLAS);
  assert.equal(d.hsb, '11');
  assert.equal(d.enlace, 'posición');
  assert.equal(d.veredicto, 'en Hoshi, no en G-01');
  const [e] = paresConOrbita([lejos], [{ ...binarias[0], primaria_gaia_dr3: '', primaria_hsb: '11' }], REGISTRO, ESTRELLAS);
  assert.equal(e.veredicto, 'calza con ORB6: DR4 reparte las masas');
  assert.equal(paresConOrbita([{ ...lejos, dec: String(40 / 3600), parallax: '50' }], binarias, REGISTRO, ESTRELLAS)[0].veredicto, 'no está en Hoshi');
});

test('Agujeros negros: nombre o identificador de candidato, distancia y estrella de Hoshi', () => {
  const [a, b] = agujerosNegros([
    { source_id: '111', gaia_black_hole_name: 'Gaia-BH1', confidence_level: '1', period: '185.6', parallax: '2.0', m1: '0.9', m2: '9.3' },
    { source_id: '7', gaia_black_hole_name: '', gaia_black_hole_candidate_id: 'Gaia-BHOI-001', confidence_level: '3', period: '', parallax: '' },
  ], REGISTRO);
  assert.equal(a.nombre, 'Gaia-BH1');
  assert.equal(a.d_pc, 500);
  assert.equal(a.hsb, '10');
  assert.equal(b.nombre, 'Gaia-BHOI-001');
  assert.equal(b.d_pc, '');
});
