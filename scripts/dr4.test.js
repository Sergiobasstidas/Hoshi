import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { parse } from 'csv-parse/sync';
import { binariasUnaOrbita, distanciasNoAplicadas, cargarContexto, LISTA_BINARIAS, LISTA_DISTANCIAS } from './catalog/dr4_listas.js';
import { banderas, contraparte, indexarVecinos, cruzar, fraccionDePar, prevision, conElementos, leerCsv } from './catalog/cruce_dr4.js';

// Preparación para Gaia DR4 (pendiente G-01). Los archivos de scripts/fixtures/dr4 son datos de EJEMPLO: tienen los
// nombres de tablas y columnas del borrador del modelo de datos de DR4 de ESA y source_id reales de las listas, pero
// los valores (paralajes, órbitas, masas) son inventados para recorrer cada caso del cruce.
const FIXTURES = new URL('./fixtures/dr4/', import.meta.url).pathname;
const sistemas = JSON.parse(fs.readFileSync(new URL('../data/processed/star_systems.json', import.meta.url), 'utf8'));
const correcciones = JSON.parse(fs.readFileSync(new URL('../data/catalog/distance_corrections.json', import.meta.url), 'utf8'));

test('Las listas cubren todas las órbitas sin reparto de masas y todas las distancias no aplicadas', () => {
  const ctx = cargarContexto();
  const binarias = binariasUnaOrbita(sistemas, ctx);
  const esperadas = Object.values(sistemas).flatMap(s => s.comps).filter(c => c.k === 'o' && c.m1 === undefined).length;
  assert.equal(binarias.length, esperadas);
  assert.ok(binarias.every(f => f.primaria_gaia_dr3 || f.primaria_hip), 'cada primaria tiene Gaia DR3 o HIP');
  assert.ok(binarias.every(f => f.a_arcsec > 0 && f.p_dias > 0));
  const distancias = distanciasNoAplicadas(correcciones, ctx);
  assert.equal(distancias.length, correcciones.noAplicadas.length);
  // Los archivos guardados están al día con los datos de hoy.
  assert.equal(leerCsv(LISTA_BINARIAS).length, binarias.length);
  assert.equal(leerCsv(LISTA_DISTANCIAS).length, distancias.length);
});

test('Contraparte DR4: mismo número, número nuevo, ambigua y sin vecino', () => {
  const v = indexarVecinos([
    { source_id: '1', dr3_source_id: '1', probable_match: 'true' },
    { source_id: '9', dr3_source_id: '2', probable_match: 'True' },
    { source_id: '7', dr3_source_id: '3', probable_match: 'true' }, { source_id: '8', dr3_source_id: '3', probable_match: 'true' },
    { source_id: '4', dr3_source_id: '4', probable_match: 'false' },
  ]);
  assert.equal(contraparte('1', v).estado, 'mismo número');
  assert.equal(contraparte('2', v).fila.source_id, '9');
  assert.match(contraparte('3', v).estado, /ambigua/);
  assert.equal(contraparte('4', v).estado, 'mismo número sin probable_match');
  assert.equal(contraparte('5', v).fila, null);
});

test('physical_flags se lee en las formas posibles y decide el reparto', () => {
  assert.deepEqual(banderas('[false,false,false,true]'), [false, false, false, true]);
  assert.deepEqual(banderas('(f f f t)').length, 0); // forma no prevista: se trata como ilegible
  assert.deepEqual(banderas('0 0 1 1'), [false, false, true, true]);
  const par = { solution_type: 'ResolvedPairAcceleration', fractional_mass_from_acceleration: '0.25', physical_flags: '[false,false,false,true]' };
  assert.equal(fraccionDePar(par, false).q, 0.25);
  assert.equal(fraccionDePar(par, true).q, 0.75);
  assert.match(fraccionDePar({ ...par, physical_flags: '[false,false,true,true]' }, false).motivo, /EXTRQ/);
  assert.match(fraccionDePar({ ...par, physical_flags: '[false,false,false,false]' }, false).motivo, /CURV/);
  assert.match(fraccionDePar({ ...par, solution_type: 'ResolvedPairLinear' }, false).motivo, /sin aceleración/);
  assert.match(fraccionDePar({ ...par, physical_flags: '' }, false).motivo, /ilegible/);
});

test('La previsión de ORB6 para la época de DR4 da separación y ángulo plausibles', () => {
  const f = conElementos(leerCsv(LISTA_BINARIAS), sistemas).find(x => x.sistema_hsb === '841542');
  const p = prevision(f);
  assert.ok(p.sep > 0 && p.sep < 2 * Number(f.a_arcsec) * 1000 * (1 + Number(f.e)));
  assert.ok(p.pa >= 0 && p.pa < 360);
});

test('Cruce completo con los datos de ejemplo', () => {
  const salida = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-'));
  const { distancias, binarias } = cruzar({ crudo: FIXTURES, salida, sistemas });
  const d = Object.fromEntries(distancias.map(x => [x.nombre, x]));
  assert.equal(d['HIP 102634'].veredicto, 'DR4 confirma la distancia de Hoshi');
  assert.equal(d['HIP 59996'].contraparte, 'número nuevo');
  assert.equal(d['HIP 59996'].veredicto, 'DR4 propone cambiar la distancia');
  assert.match(d['HIP 37577'].fuente_paralaje, /nss_two_body_orbit/); // RUWE alta, vale la paralaje orbital
  assert.equal(d['HIP 37577'].d_dr4, 400);
  assert.match(d['HIP 10332'].contraparte, /ambigua/);
  assert.equal(d['HIP 55621'].veredicto, 'DR4 sin paralaje útil');
  assert.ok(distancias.filter(x => x.veredicto === 'sin contraparte en DR4').length > 180);

  const b = Object.fromEntries(binarias.map(x => [`${x.sistema_hsb} ${x.par}`, x]));
  // Par resuelto con aceleración, hallado por el Gaia de la compañera; Gaia la llama primaria: q = 1 − 0,40.
  assert.equal(b['841542 HU 115'].q, 0.6);
  assert.equal(b['841542 HU 115'].veredicto, 'DR4 permite repartir las masas');
  // Par hallado por separación y ángulo previstos, invertido; RUWE alta: paralaje común del par.
  assert.equal(b['20653 HEI 299'].q, 0.7);
  assert.match(b['20653 HEI 299'].fuente_paralaje, /nss_resolved_pair/);
  assert.match(b['20653 HEI 299'].fuente_q, /separación y ángulo/);
  // Órbita astrométrica + espectroscópica de doble línea con el mismo período: masas medidas.
  assert.ok(Math.abs(b['256544 GAA 18'].q - 0.55 / 1.3) < 1e-3);
  assert.match(b['256544 GAA 18'].fuente_q, /nss_masses ASTROSPECTROSB2/);
  // Órbita NSS de otro período: subsistema interior; masas con isócronas (m1_ref): no se usan.
  assert.equal(b['1739115 MCY 4'].veredicto, 'DR4 solo actualiza la masa total');
  assert.match(b['1739115 MCY 4'].notas, /subsistema interior/);
  // Par con EXTRQ: no reparte.
  assert.match(b['1909176 A 253'].notas, /EXTRQ/);
  assert.equal(b['1909176 A 253'].q, '');
  // Sin Gaia DR3: por HIP.
  assert.equal(b['122757 KRV 54'].contraparte, 'por HIP');
  assert.ok(b['122757 KRV 54'].masa_total_dr4 > 0);
  // El reparto suma la masa total.
  const x = b['841542 HU 115'];
  assert.ok(Math.abs(x.m1_propuesta + x.m2_propuesta - x.masa_total_dr4) < 0.01);
  assert.ok(fs.existsSync(path.join(salida, 'revision_binarias.csv')));
});

// Servicio TAP falso: responde con los CSV de ejemplo filtrados por los identificadores de la consulta.
function servidorTap({ quitarColumna } = {}) {
  const tablas = Object.fromEntries(fs.readdirSync(FIXTURES).map(n => [n.replace('.csv', ''), fs.readFileSync(path.join(FIXTURES, n), 'utf8')]));
  const consultas = [];
  const server = http.createServer((req, res) => {
    let cuerpo = '';
    req.on('data', c => { cuerpo += c; });
    req.on('end', () => {
      const q = new URLSearchParams(cuerpo).get('QUERY') ?? '';
      consultas.push(q);
      res.setHeader('Content-Type', 'text/csv');
      if (/TAP_SCHEMA\.columns/i.test(q)) {
        const filas = ['table_name,column_name'];
        for (const [t, texto] of Object.entries(tablas)) {
          // Las tablas de ejemplo de vecinos y HIP llevan unidas las columnas de gaia_source.
          const cab = texto.split('\n')[0].split(',');
          const propias = t === 'dr3_neighbourhood' ? cab.slice(0, 6) : t === 'hipparcos2_best_neighbour' ? cab.slice(0, 4) : cab;
          for (const c of propias) if (`${t}.${c}` !== quitarColumna) filas.push(`gaiadr4.${t},${c}`);
        }
        for (const c of ['source_id', ...tablas.dr3_neighbourhood.split('\n')[0].split(',').slice(6)]) filas.push(`gaiadr4.gaia_source,${c}`);
        return res.end(filas.join('\n') + '\n');
      }
      const tabla = q.match(/FROM gaiadr4\.(\w+)/)[1];
      const ids = new Set([...q.matchAll(/IN \(([^)]*)\)/g)].flatMap(m => m[1].split(',')));
      const filas = parse(tablas[tabla], { columns: true });
      const clave = { dr3_neighbourhood: ['dr3_source_id'], hipparcos2_best_neighbour: ['original_ext_source_id'], nss_resolved_pair: ['source_id', 'source_id_secondary'] }[tabla] ?? ['source_id'];
      const cab = tablas[tabla].split('\n')[0];
      const lineas = tablas[tabla].trim().split('\n').slice(1).filter((_, i) => clave.some(k => ids.has(filas[i][k])));
      res.end([cab, ...lineas].join('\n') + '\n');
    });
  });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({ server, consultas, url: `http://127.0.0.1:${server.address().port}` })));
}

const python = (args) => new Promise((ok) => {
  const p = spawn('python3', ['scripts/catalog/descargar_dr4.py', ...args], { cwd: new URL('..', import.meta.url).pathname });
  let salida = '';
  p.stdout.on('data', c => { salida += c; });
  p.stderr.on('data', c => { salida += c; });
  p.on('close', codigo => ok({ codigo, salida }));
});

test('comprobar detecta una columna que falta en el servicio', async () => {
  const bien = await servidorTap();
  const r1 = await python(['comprobar', '--tap', bien.url]);
  bien.server.close();
  assert.equal(r1.codigo, 0, r1.salida);
  const mal = await servidorTap({ quitarColumna: 'nss_resolved_pair.fractional_mass_from_acceleration' });
  const r2 = await python(['comprobar', '--tap', mal.url]);
  mal.server.close();
  assert.equal(r2.codigo, 1, r2.salida);
  assert.match(r2.salida, /fractional_mass_from_acceleration/);
});

test('descargar contra el servicio falso deja los mismos datos que el ejemplo, y el cruce los lee igual', async () => {
  const { server, consultas, url } = await servidorTap();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const r = await python(['descargar', '--tap', url, '--salida', dir, '--pausa', '0']);
  server.close();
  assert.equal(r.codigo, 0, r.salida);
  for (const t of ['dr3_neighbourhood', 'hipparcos2_best_neighbour', 'nss_two_body_orbit', 'nss_resolved_pair', 'nss_masses']) {
    assert.equal(leerCsv(path.join(dir, `${t}.csv`)).length, leerCsv(path.join(FIXTURES, `${t}.csv`)).length, t);
  }
  assert.ok(consultas.every(q => q.length < 60000), 'lotes de tamaño razonable');
  assert.match(fs.readFileSync(path.join(dir, 'FUENTES.md'), 'utf8'), /sha256/);
  const a = cruzar({ crudo: dir, salida: fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-')), sistemas });
  const b = cruzar({ crudo: FIXTURES, salida: fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-')), sistemas });
  assert.deepEqual(a, b);
});
