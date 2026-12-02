import test from 'node:test';
import assert from 'node:assert/strict';
import { leerListado, leerMd5, valor, filasACsv, PRODUCTOS, GRANDES, NSS, NSS_EXTRA, VARIABLES, enParalelo } from './catalog/descargar_dr4_cdn.js';
import { cercanas, paresConOrbita, agujerosNegros, resumirVerificacion, planetasConocidos, masaMinima } from './catalog/revision_dr4_verificacion.js';
import { caminoHealpix, regionDe, leerTamanos, COLUMNAS, COLUMNAS_VECINOS, unirVecinos, bufferRemoto, limitador, buscador, MAX_PODA, EXTRAS, clavesDe, Extractor } from './catalog/extraer_dr4_cdn.js';
import { cargarDr4, revisarBinaria, paralajeDr4, parejaSeparada, indexarVecinos, prevision } from './catalog/cruce_dr4.js';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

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
  assert.ok([...NSS, ...NSS_EXTRA, ...VARIABLES].every(t => PRODUCTOS[t] && GRANDES.has(t)));
  assert.ok(GRANDES.has('dr3_neighbourhood') && !GRANDES.has('bright_source_astrometry'));
  assert.ok(!GRANDES.has('rv_constrained_single_systems') && !GRANDES.has('vari_planetary_transit'));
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

// Extracción de las filas de G-01 desde los Parquet del CDN (extraer_dr4_cdn.js). Datos inventados salvo los
// source_id de las regiones, que son de archivos reales de GaiaSource de DR4.

test('Regiones del CDN: el source_id dice en qué píxel del cielo está la fuente', () => {
  // GaiaSource_0010_001_001.parquet trae 39320700472894464 y 42599654602322304.
  assert.ok(caminoHealpix(39320700472894464n).startsWith('0010'));
  assert.equal(caminoHealpix('42599654602322304').length, 13);
  const regiones = new Set(['000', '0010', '0011', 'B23', 'B231']);
  assert.equal(regionDe('39320700472894464', regiones), '0010');
  assert.equal(regionDe('6755287982364824704', regiones), 'B231'); // píxel base 11 → «B»; gana la región más profunda
  assert.equal(regionDe('6755287982364824704', new Set(['000'])), null);
  assert.deepEqual(leerTamanos('./data/region=000/sector_001/X_000_001_001.parquet\t250\n./data/region=B332/sector_001/X_B332_001_002.parquet\t7\n\n'), [
    { relativo: 'data/region=000/sector_001/X_000_001_001.parquet', bytes: 250, region: '000' },
    { relativo: 'data/region=B332/sector_001/X_B332_001_002.parquet', bytes: 7, region: 'B332' },
  ]);
});

test('Mismas columnas que la descarga por TAP (descargar_dr4.py)', () => {
  const py = fs.readFileSync(new URL('./catalog/descargar_dr4.py', import.meta.url), 'utf8');
  for (const t of ['gaia_source', 'dr3_neighbourhood', 'nss_two_body_orbit', 'nss_resolved_pair', 'nss_masses', 'vari_cepheid',
    'vari_rrlyrae', 'vari_eclipsing_binary', 'vari_long_period_variable', 'vari_planetary_transit', 'vari_compact_companion', 'vari_flaring_star']) {
    const lista = py.match(new RegExp(`"${t}": \\[([^\\]]*)\\]`))[1];
    assert.deepEqual(COLUMNAS[t], [...lista.matchAll(/"(\w+)"/g)].map(m => m[1]), t);
  }
  assert.deepEqual(COLUMNAS.nss_masses_supp, COLUMNAS.nss_masses);
  assert.equal(COLUMNAS_VECINOS.length, 6 + 31);
});

test('Vecinos con las columnas de gaia_source unidas, como el LEFT JOIN de la consulta TAP', () => {
  const vecinos = [
    { source_id: '50', dr3_source_id: '7', angular_distance: '1.5', probable_match: 'true' },
    { source_id: '3', dr3_source_id: '7', angular_distance: '90', probable_match: 'false' },
    { source_id: '2', dr3_source_id: '1', angular_distance: '0.1', probable_match: 'true' },
  ];
  const out = unirVecinos(vecinos, [{ source_id: '50', parallax: '10.5', ruwe: '1.1' }]);
  assert.deepEqual(out.map(f => [f.dr3_source_id, f.source_id]), [['1', '2'], ['7', '3'], ['7', '50']]);
  assert.deepEqual(Object.keys(out[0]), COLUMNAS_VECINOS);
  assert.equal(out[2].parallax, '10.5');
  assert.equal(out[2].probable_match, 'true');
  assert.equal(out[1].parallax, undefined); // no está en gaia_source: columna vacía en el CSV
});

test('Lectura por rango HTTP: reintenta los cortes y no acepta el archivo entero', async () => {
  const datos = Buffer.from('0123456789abcdef');
  let pedidos = 0;
  const servidor = http.createServer((req, res) => {
    pedidos++;
    if (pedidos === 1) return res.writeHead(503).end();
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '');
    if (req.url === '/sin-rango' || !m) return res.writeHead(200).end(datos);
    res.writeHead(206, { 'Content-Range': `bytes ${m[1]}-${m[2]}/${datos.length}` }).end(datos.subarray(+m[1], +m[2] + 1));
  });
  await new Promise(ok => servidor.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${servidor.address().port}`;
  try {
    const cuenta = { pedidos: 0, bytes: 0 };
    const f = bufferRemoto(`${base}/a.parquet`, datos.length, { cuenta, espera: 1 });
    assert.equal(Buffer.from(await f.slice(4, 8)).toString(), '4567');
    assert.equal(Buffer.from(await f.slice(12)).toString(), 'cdef');
    assert.deepEqual(cuenta, { pedidos: 2, bytes: 8 });
    await assert.rejects(bufferRemoto(`${base}/sin-rango`, datos.length, { espera: 1, intentos: 2 }).slice(0, 4), /HTTP 200/);
  } finally {
    servidor.close();
  }
});

test('Búsqueda por identificadores: sin repetidos, como texto para el Set y como entero para las páginas', () => {
  const b = buscador(['5853498713190525696', '7', '7']);
  assert.deepEqual([...b.conjunto], ['5853498713190525696', '7']);
  assert.deepEqual(b.filtro, { source_id: { $in: [5853498713190525696n, 7n] } });
  const par = buscador(['7'], ['source_id', 'source_id_secondary']);
  assert.deepEqual(par.filtro, { $or: [{ source_id: { $in: [7n] } }, { source_id_secondary: { $in: [7n] } }] });
  // Todo el registro: sin poda por páginas (se lee el archivo entero del disco), pero el Set sigue filtrando.
  const muchos = buscador(Array.from({ length: MAX_PODA + 1 }, (_, i) => String(i + 1)));
  assert.equal(muchos.filtro, undefined);
  assert.equal(muchos.conjunto.size, MAX_PODA + 1);
});

test('Limitador: nunca más tareas a la vez que las permitidas', async () => {
  const turno = limitador(2);
  let activas = 0, maximo = 0;
  await Promise.all(Array.from({ length: 6 }, () => turno(async () => {
    maximo = Math.max(maximo, ++activas);
    await new Promise(ok => setTimeout(ok, 3));
    activas--;
  })));
  assert.equal(maximo, 2);
});

test('Cruce sin la tabla de Hipparcos de DR4: lo dice, no inventa que el HIP no está', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-cdn-'));
  fs.writeFileSync(path.join(dir, 'dr3_neighbourhood.csv'), `${COLUMNAS_VECINOS.join(',')}\n`);
  const dr4 = cargarDr4(dir);
  assert.equal(dr4.hip, null);
  const r = revisarBinaria({ sistema_hsb: '1', primaria_gaia_dr3: '', primaria_hip: '32349', p_dias: '18300', a_arcsec: '7.5' }, dr4);
  assert.equal(r.veredicto, 'sin contraparte en DR4');
  assert.match(r.contraparte, /sin la tabla de Hipparcos de DR4/);
});

test('Tablas extra: se leen solo si están bajadas enteras, y los pares por cualquiera de las dos estrellas', () => {
  assert.ok(EXTRAS.every(t => PRODUCTOS[t] && COLUMNAS[t]?.[0] === 'source_id'));
  assert.deepEqual(clavesDe('optical_pair'), ['source_id', 'source_id_secondary']);
  assert.deepEqual(clavesDe('nss_resolved_pair_supp'), ['source_id', 'source_id_secondary']);
  assert.deepEqual(clavesDe('nss_multiple_orbits'), ['source_id']);
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'dr4-extras-'));
  const relativo = 'data/region=000/sector_001/A.parquet';
  fs.mkdirSync(path.join(local, 'optical_pair', path.dirname(relativo)), { recursive: true });
  fs.writeFileSync(path.join(local, 'optical_pair', relativo), 'abc');
  const ex = new Extractor({ local });
  assert.equal(ex.completa('optical_pair', [{ relativo, bytes: 3 }]), true);
  assert.equal(ex.completa('optical_pair', [{ relativo, bytes: 4 }]), false);
  assert.equal(ex.completa('optical_pair', [{ relativo, bytes: 3 }, { relativo: 'data/region=001/sector_001/B.parquet', bytes: 3 }]), false);
  assert.equal(new Extractor({ local: null }).completa('optical_pair', [{ relativo, bytes: 3 }]), false);
  fs.rmSync(local, { recursive: true });
});

test('RUWE vacía de DR4: vale si la astrometría es de una solución orbital, si no no se usa', () => {
  const g = { parallax: '20', parallax_error: '0.1', phot_g_mean_mag: '9', ruwe: '', unreliable_astrometry: '' };
  const orbital = paralajeDr4({ ...g, astrometry_origin: 'nss_two_body_orbit' });
  assert.equal(orbital.plx, 20);
  assert.match(orbital.fuente, /nss_two_body_orbit/);
  assert.equal(paralajeDr4({ ...g, astrometry_origin: 'nss_multiple_orbits' }).plx, 20);
  for (const origen of ['gaia_source_environment', 'crowded_field_source', 'nss_acceleration_astro', 'nss_vim_fl', '']) {
    const p = paralajeDr4({ ...g, astrometry_origin: origen });
    assert.equal(p.plx, null, origen);
    assert.match(p.motivo, /sin RUWE/);
  }
  // Una solución orbital publicada aparte sigue sirviendo como antes.
  const conOrbita = paralajeDr4({ ...g, astrometry_origin: 'gaia_source_environment' },
    [{ solution_type: 'Orbital', parallax: '19.8', parallax_error: '0.2' }]);
  assert.equal(conOrbita.plx, 19.8);
  assert.equal(paralajeDr4({ ...g, ruwe: '1.1', astrometry_origin: 'all_source_astrometry' }).fuente, 'gaia_source DR4');
  assert.equal(paralajeDr4({ ...g, ruwe: '1.6', astrometry_origin: 'all_source_astrometry' }).plx, null);
  // Con RUWE alta también sirve una órbita astrométrica combinada con velocidad radial; una solo espectroscópica no.
  const alta = { ...g, ruwe: '3', astrometry_origin: 'all_source_astrometry' };
  assert.equal(paralajeDr4(alta, [{ solution_type: 'AstroSpectroSB1', parallax: '19.9', parallax_error: '0.1' }]).plx, 19.9);
  assert.equal(paralajeDr4(alta, [{ solution_type: 'SB1', parallax: '19.9', parallax_error: '0.1' }]).plx, null);
});

test('Error conocido de DR4: paralaje vacía en gaia_source por una solución con aceleración, se toma la de esa solución', () => {
  const g = { parallax: '', parallax_error: '', phot_g_mean_mag: '7', ruwe: '', unreliable_astrometry: '', astrometry_origin: 'nss_acceleration_astro' };
  const buena = paralajeDr4(g, [], [{ solution_type: 'JerkColour', parallax: '3.16', parallax_error: '0.013', ruwe: '0.99' }]);
  assert.equal(buena.plx, 3.16);
  assert.equal(buena.fuente, 'nss_acceleration_astro DR4 (JerkColour)');
  // Su propia RUWE se juzga igual que la de gaia_source.
  const alta = paralajeDr4(g, [], [{ solution_type: 'JerkColour', parallax: '3.16', parallax_error: '0.013', ruwe: '2.5' }]);
  assert.equal(alta.plx, null);
  assert.match(alta.motivo, /RUWE 2.5/);
  assert.match(paralajeDr4(g, [], []).motivo, /sin paralaje/);
  // Solo para ese origen: otra fuente sin paralaje no toma la de una aceleración.
  assert.equal(paralajeDr4({ ...g, astrometry_origin: 'all_source_astrometry' }, [], [{ solution_type: 'JerkColour', parallax: '3.16', parallax_error: '0.013', ruwe: '0.99' }]).plx, null);
});

test('Binaria que DR3 veía como una sola fuente y DR4 separa: vale el par que calza con ORB6', () => {
  const f = { sistema_hsb: '9', wds: '00000+0000', par: 'X 1', componente: 'B', primaria_gaia_dr3: '1000', p_dias: '3652.5',
    t_mjd: '55000', e: '0.3', a_ua: '20', i: '60', node: '100', w: '40', a_arcsec: '0.4', masa_total: '2', d_hoshi: '50' };
  const prev = prevision(f);
  const vecino = (id, g) => ({ source_id: id, dr3_source_id: '1000', probable_match: 'false', parallax: '20', parallax_error: '0.05',
    ruwe: '', astrometry_origin: 'gaia_source_environment', phot_g_mean_mag: g });
  const vecinos = indexarVecinos([vecino('2001', '8.0'), vecino('2002', '8.5')]);
  // Gaia llama primaria a la más débil: el ángulo va girado 180° y la fracción es la de nuestra primaria.
  const par = { source_id: '2002', source_id_secondary: '2001', solution_type: 'ResolvedPairAcceleration', separation: String(prev.sep),
    position_angle: String((prev.pa + 180) % 360), fractional_mass_from_acceleration: '0.6', physical_flags: '[false,false,false,true]',
    parallax: '20', parallax_error: '0.05' };
  const dr4 = { vecinos, hip: null, orbitas: new Map(), masas: new Map(), pares: [par], hay: true };
  const r = revisarBinaria(f, dr4);
  assert.match(r.contraparte, /pareja separada en DR4 \(por separación y ángulo previstos\)/);
  assert.equal(r.primaria_dr4, '2001');
  assert.equal(r.companera_dr4, '2002');
  assert.equal(r.q, 0.4);
  assert.equal(r.veredicto, 'DR4 permite repartir las masas');
  assert.match(r.fuente_paralaje, /nss_resolved_pair/);
  // Un par con otra separación no es el de ORB6.
  const lejos = { ...dr4, pares: [{ ...par, separation: String(prev.sep * 5) }] };
  assert.equal(parejaSeparada('1000', lejos, prev), null);
  assert.equal(revisarBinaria(f, lejos).veredicto, 'sin contraparte en DR4');
  // Sin elementos para prever: solo si hay un único par entre los vecinos.
  assert.match(parejaSeparada('1000', dr4, null).como, /único par/);
  const dos = { ...dr4, vecinos: indexarVecinos([vecino('2001', '8.0'), vecino('2002', '8.5'), vecino('2003', '9')]),
    pares: [par, { ...par, source_id: '2003' }] };
  assert.equal(parejaSeparada('1000', dos, null), null);
});

test('Planetas conocidos: Gaia da inclinación y masa real solo si su bamboleo calza con la velocidad radial', () => {
  const rad = g => String(g * Math.PI / 180);
  const fila = (id, o) => ({
    source_id: id, source_name: `Estrella ${id}`, solution_type: 'OrbitalAlternativeExtRvConstrained', fit_bic: '-100',
    semi_major_axis: '0.2', semi_major_axis_error_p: '0.01', semi_major_axis_error_m: '0.01',
    inclination: rad(30), inclination_error_p: rad(1), inclination_error_m: rad(1), longitude_node: rad(-30),
    period: '400', p_rv: '400', param_ids: 'b', m2_lower: '2', m_plan_rv: '1', m_plan_rv_prov: 'Msini', a0_rv: '0.1',
    k_rv: '28.4329', e_rv: '0', m_star_rv: '1', ...o,
  });
  const simples = [
    fila('1'),
    fila('1', { solution_type: 'OrbitalAlternativeAccelerationExtRvConstrained', fit_bic: '-50', m2_lower: '9' }),
    fila('2', { a0_rv: '0.03' }),
    fila('3', { semi_major_axis_error_p: '0.1', semi_major_axis_error_m: '0.1' }),
    fila('4', { period: '480' }),
  ];
  const multiples = [{
    ...fila('5'), solution_type: 'OrbitalAlternativeMultipleExtRvConstrained', param_ids1: 'b', param_ids2: 'c', m3_lower: '0.5',
    semi_major_axis1: '0.2', semi_major_axis1_error_p: '0.01', semi_major_axis1_error_m: '0.01', inclination1: rad(30),
    inclination1_error_p: rad(1), inclination1_error_m: rad(1), period1: '400', p_rv1: '400', m_plan_rv_prov1: 'Msini', a0_rv1: '0.1',
    semi_major_axis2: '0.05', semi_major_axis2_error_p: '0.001', semi_major_axis2_error_m: '0.001', inclination2: rad(90),
    inclination2_error_p: rad(2), inclination2_error_m: rad(2), period2: '1000', p_rv2: '1000', m_plan_rv_prov2: 'Mass', a0_rv2: '0.05',
  }];
  const registro = ['1', '2', '3', '4', '5'].map(id => ({ hsb: `h${id}`, gaia_dr3: id, estado: 'activa' }));
  const hoshi = { systems: ['1', '2', '3', '4', '5'].map(id => ({ i: `h${id}`, h: `Estrella ${id}`,
    p: [{ n: `Estrella ${id} b`, m: 317.828, mp: 'Msini', inc: 60, s: 'i' }, { n: `Estrella ${id} c`, m: 100, mp: 'Mass', inc: 88, s: '' }] })) };
  const out = planetasConocidos(simples, multiples, registro, hoshi);
  const de = (id, letra) => out.find(f => f.source_id === id && f.letra === letra);
  // La solución de menor BIC; a0·sen 30° = 0,1 = a0_rv: calza, con la masa de DR4 y el nodo llevado a 0–360°.
  assert.equal(de('1', 'b').veredicto, 'calza');
  assert.equal(de('1', 'b').masa_dr4_mj, 2);
  // Masa real con la inclinación de Gaia: la mínima (K = 28,4 m/s, 400 d, 1 M☉: ~1,1 MJ) / sen 30°.
  assert.ok(Math.abs(de('1', 'b').masa_real_mj / (2 * de('1', 'b').masa_minima_rv_mj) - 1) < 1e-3);
  assert.ok(Math.abs(masaMinima(28.4329, 365.25, 0, 1) - 1) < 0.002);
  assert.equal(de('1', 'b').soluciones, 2);
  assert.equal(de('1', 'b').inclinacion_supuesta, 'sí');
  assert.equal(de('1', 'b').nodo, 330);
  assert.equal(de('1', 'b').planeta_hoshi, 'Estrella 1 b');
  assert.equal(de('2', 'b').veredicto, 'bamboleo mayor que el esperado');
  assert.equal(de('3', 'b').veredicto, 'bamboleo débil');
  assert.equal(de('4', 'b').veredicto, 'período distinto');
  // Dos Keplerianas: la segunda usa m3_lower y, con masa real, se compara a0 sin la inclinación.
  assert.equal(de('5', 'c').veredicto, 'calza');
  assert.equal(de('5', 'c').masa_dr4_mj, 0.5);
  assert.equal(de('5', 'c').planeta_hoshi, 'Estrella 5 c');
  const r = resumirVerificacion({ cerc: [], pares: [], exo: [], bh: [], brillantes: [], conocidos: out }).planetas_conocidos;
  assert.equal(r.calzan_en_hoshi, 3);
  assert.equal(r.con_inclinacion_supuesta, 2);
});
