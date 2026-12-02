import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import zlib from 'node:zlib';
import { parse } from 'csv-parse/sync';
import { binariasUnaOrbita, distanciasNoAplicadas, cargarContexto, LISTA_BINARIAS, LISTA_DISTANCIAS } from './catalog/dr4_listas.js';
import { banderas, contraparte, indexarVecinos, cruzar, fraccionDePar, prevision, conElementos, leerCsv, cargarDr4 } from './catalog/cruce_dr4.js';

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

// Servicio TAP falso (sync y async con UWS, subida TAP_UPLOAD en multipart): responde con los CSV de ejemplo
// filtrados por los identificadores de la consulta. `saturadoHasta` simula un archivo saturado (HTTP 429) las
// primeras N peticiones; `quitarColumna` simula una columna que no se publicó.
const TABLAS_EJEMPLO = Object.fromEntries(fs.readdirSync(FIXTURES).map(n => [n.replace('.csv', ''), fs.readFileSync(path.join(FIXTURES, n), 'utf8')]));
const PROPIAS = { dr3_neighbourhood: 6, hipparcos2_best_neighbour: 4 }; // estas dos llevan unidas columnas de gaia_source

function leerCuerpo(req, cuerpo) {
  const tipo = req.headers['content-type'] ?? '';
  if (!tipo.startsWith('multipart/form-data')) return { campos: Object.fromEntries(new URLSearchParams(cuerpo.toString('utf8'))), ids: null };
  const limite = tipo.split('boundary=')[1];
  const campos = {};
  let ids = null;
  for (const parte of cuerpo.toString('utf8').split(`--${limite}`)) {
    const m = parte.match(/name="([^"]+)"(?:; filename="[^"]*")?[^\r]*\r\n(?:Content-Type:[^\r]*\r\n)?\r\n([\s\S]*)\r\n$/);
    if (!m) continue;
    if (m[1] === 'ids') ids = [...m[2].matchAll(/<TD>([^<]*)<\/TD>/g)].map(x => x[1]);
    else campos[m[1]] = m[2];
  }
  return { campos, ids };
}

// Columnas que «publica» el servicio falso: las de cada CSV de ejemplo (gaia_source suma las que van unidas a los
// vecinos), menos `quitarColumna` ('tabla.columna') y las tablas de `sinTablas`.
function columnasEjemplo(quitarColumna, sinTablas = []) {
  const out = {};
  for (const [t, texto] of Object.entries(TABLAS_EJEMPLO)) {
    if (sinTablas.includes(t)) continue;
    const cab = texto.split('\n')[0].split(',');
    out[t] = (PROPIAS[t] ? cab.slice(0, PROPIAS[t]) : cab).filter(c => `${t}.${c}` !== quitarColumna);
  }
  for (const c of TABLAS_EJEMPLO.dr3_neighbourhood.split('\n')[0].split(',').slice(6)) {
    if (!out.gaia_source.includes(c) && `gaia_source.${c}` !== quitarColumna) out.gaia_source.push(c);
  }
  return out;
}

function vosi(columnas) {
  const tablas = Object.entries(columnas).map(([t, cs]) =>
    `<table><name>gaiadr4.${t}</name>${cs.map(c => `<column><name>${c}</name></column>`).join('')}</table>`).join('');
  return `<?xml version="1.0"?><vosi:tableset xmlns:vosi="http://www.ivoa.net/xml/VOSITables/v1.0"><schema><name>gaiadr4</name>${tablas}</schema></vosi:tableset>`;
}

function responderConsulta(q, idsSubidos, columnas) {
  if (/TAP_SCHEMA\.columns/i.test(q)) {
    const filas = ['table_name,column_name'];
    for (const [t, cs] of Object.entries(columnas)) for (const c of cs) filas.push(`gaiadr4.${t},${c}`);
    return filas.join('\n') + '\n';
  }
  const tabla = q.match(/gaiadr4\.(\w+)/)[1];
  const texto = TABLAS_EJEMPLO[tabla];
  const cab = texto.split('\n')[0];
  const filas = parse(texto, { columns: true });
  const lineas = texto.trim().split('\n').slice(1);
  let elegir = () => true;
  const enSubida = q.match(/ON \w+\.(\w+) = u\.\w+/);
  const enLista = q.match(/\w+\.(\w+) IN \(([^)]*)\)/);
  const tramo = q.match(/phot_g_mean_mag >= (-?[\d.]+) AND phot_g_mean_mag < (-?[\d.]+)/);
  if (enSubida) {
    const ids = new Set(idsSubidos);
    elegir = f => ids.has(f[enSubida[1]]);
  } else if (enLista) {
    const ids = new Set(enLista[2].split(','));
    elegir = f => ids.has(f[enLista[1]]) || (tabla === 'nss_resolved_pair' && ids.has(f.source_id_secondary));
  } else if (tramo) {
    elegir = f => Number(f.phot_g_mean_mag) >= Number(tramo[1]) && Number(f.phot_g_mean_mag) < Number(tramo[2]);
  }
  return [cab, ...lineas.filter((_, i) => elegir(filas[i]))].join('\n') + '\n';
}

function servidorTap({ quitarColumna, saturadoHasta = 0, sinVosi = false, sinTablas = [], faseFallaHasta = 0 } = {}) {
  const consultas = [], trabajos = new Map();
  const columnas = columnasEjemplo(quitarColumna, sinTablas);
  let peticiones = 0, siguiente = 0, fases = 0;
  const server = http.createServer((req, res) => {
    const partes = [];
    req.on('data', c => partes.push(c));
    req.on('end', () => {
      peticiones++;
      if (peticiones <= saturadoHasta) {
        res.statusCode = 429;
        return res.end('<html><body>SERVICE ERROR - 429 User (anonymous) has reached the maximum number of jobs allowed per user in the queue (50).</body></html>');
      }
      const url = new URL(req.url, 'http://x');
      const { campos, ids } = leerCuerpo(req, Buffer.concat(partes));
      if (url.pathname === '/tables' && !sinVosi) return res.end(vosi(columnas));
      if (url.pathname === '/sync') {
        consultas.push(campos.QUERY);
        res.setHeader('Content-Type', 'text/csv');
        return res.end(responderConsulta(campos.QUERY, ids, columnas));
      }
      if (url.pathname === '/async' && req.method === 'POST') {
        const id = String(++siguiente);
        consultas.push(campos.QUERY);
        trabajos.set(id, responderConsulta(campos.QUERY, ids, columnas));
        res.writeHead(303, { Location: `/async/${id}` });
        return res.end();
      }
      const m = url.pathname.match(/^\/async\/(\d+)(\/.*)?$/);
      if (m && trabajos.has(m[1])) {
        if (req.method === 'POST' && campos.ACTION === 'DELETE') {
          trabajos.delete(m[1]);
          res.writeHead(303, { Location: '/async' });
          return res.end();
        }
        if (m[2] === '/phase') {
          if (++fases <= faseFallaHasta) {
            res.statusCode = 503;
            return res.end('<html><body>Service Unavailable</body></html>');
          }
          return res.end('COMPLETED');
        }
        if (m[2] === '/results/result') return res.end(trabajos.get(m[1]));
        return res.end(`<uws:job xmlns:uws="http://www.ivoa.net/xml/UWS/v1.0"><uws:jobId>${m[1]}</uws:jobId></uws:job>`);
      }
      res.statusCode = 404;
      res.end('no');
    });
  });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({
    server, consultas, trabajos, url: `http://127.0.0.1:${server.address().port}`,
  })));
}

const python = (args) => new Promise((ok) => {
  const p = spawn('python3', ['scripts/catalog/descargar_dr4.py', ...args], { cwd: new URL('..', import.meta.url).pathname });
  let salida = '';
  p.stdout.on('data', c => { salida += c; });
  p.stderr.on('data', c => { salida += c; });
  p.on('close', codigo => ok({ codigo, salida }));
});

test('comprobar lee las columnas por VOSI (o por TAP_SCHEMA si no hay VOSI) y detecta una que falta', async () => {
  const bien = await servidorTap();
  const r1 = await python(['comprobar', '--tap', bien.url]);
  bien.server.close();
  assert.equal(r1.codigo, 0, r1.salida);
  assert.equal(bien.consultas.length, 0, 'VOSI no hace fila: ninguna consulta ADQL');
  const mal = await servidorTap({ quitarColumna: 'nss_resolved_pair.fractional_mass_from_acceleration', sinVosi: true });
  const r2 = await python(['comprobar', '--tap', mal.url]);
  mal.server.close();
  assert.equal(r2.codigo, 1, r2.salida);
  assert.match(r2.salida, /fractional_mass_from_acceleration/);
  assert.match(mal.consultas[0], /TAP_SCHEMA/);
});

const TABLAS_G01 = ['dr3_neighbourhood', 'hipparcos2_best_neighbour', 'nss_two_body_orbit', 'nss_resolved_pair', 'nss_masses',
  'nss_two_body_orbit_supp', 'nss_resolved_pair_supp', 'nss_masses_supp'];

for (const modo of [['--modo', 'async'], ['--modo', 'sync', '--sin-subida']]) {
  test(`descargar (${modo.join(' ')}) deja los mismos datos que el ejemplo, y el cruce los lee igual`, async () => {
    const { server, consultas, trabajos, url } = await servidorTap();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
    const r = await python(['descargar', 'hip', '--tap', url, '--salida', dir, '--pausa', '0', ...modo]);
    server.close();
    assert.equal(r.codigo, 0, r.salida);
    for (const t of TABLAS_G01) {
      assert.equal(leerCsv(path.join(dir, `${t}.csv`)).length, leerCsv(path.join(FIXTURES, `${t}.csv`)).length, t);
    }
    assert.ok(consultas.every(q => q.length < 60000), 'consultas de tamaño razonable');
    assert.equal(trabajos.size, 0, 'cada trabajo async se borra al terminar');
    const fuentes = fs.readFileSync(path.join(dir, 'FUENTES.md'), 'utf8');
    for (const t of TABLAS_G01) assert.match(fuentes, new RegExp(`\`${t}\\.csv\``));
    const a = cruzar({ crudo: dir, salida: fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-')), sistemas });
    const b = cruzar({ crudo: FIXTURES, salida: fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-')), sistemas });
    assert.deepEqual(a, b);
  });
}

test('Con el archivo saturado termina con código 3 y al reintentar sigue donde quedó', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const s1 = await servidorTap();
  const r1 = await python(['descargar', '--tap', s1.url, '--salida', dir, '--pausa', '0']);
  s1.server.close();
  assert.equal(r1.codigo, 0, r1.salida);
  fs.rmSync(path.join(dir, 'nss_masses.csv'));
  fs.rmSync(fs.readdirSync(path.join(dir, 'partes', 'nss_masses.csv'), { withFileTypes: true })
    .map(e => path.join(dir, 'partes', 'nss_masses.csv', e.name)).find(r => r.endsWith('.csv')));
  const s2 = await servidorTap({ saturadoHasta: 1000 });
  const r2 = await python(['descargar', '--tap', s2.url, '--salida', dir, '--pausa', '0']);
  s2.server.close();
  assert.equal(r2.codigo, 3, r2.salida);
  assert.match(r2.salida, /SATURADO/);
  const s3 = await servidorTap();
  const r3 = await python(['descargar', '--tap', s3.url, '--salida', dir, '--pausa', '0']);
  s3.server.close();
  assert.equal(r3.codigo, 0, r3.salida);
  // Solo se pidió de nuevo lo que faltaba: el lote de nss_masses.
  assert.deepEqual(s3.consultas.map(q => q.match(/gaiadr4\.\w+/)[0]), ['gaiadr4.nss_masses']);
  assert.equal(leerCsv(path.join(dir, 'nss_masses.csv')).length, leerCsv(path.join(FIXTURES, 'nss_masses.csv')).length);
});

test('todo: brillantes, registro, Hipparcos completo y capa contra el servicio falso', async () => {
  const { server, url } = await servidorTap();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const r = await python(['todo', '--tap', url, '--salida', dir, '--pausa', '0']);
  server.close();
  assert.equal(r.codigo, 0, r.salida);
  assert.equal(leerCsv(path.join(dir, 'bright_source_astrometry.csv')).length, 2);
  const gz = f => parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f))).toString('utf8'), { columns: true });
  // Del registro HSB salen las fuentes de ejemplo cuyo Gaia DR3 está en el registro.
  const vecinos = gz('registro/dr3_neighbourhood.csv.gz');
  assert.ok(vecinos.length > 0 && vecinos.length <= 13);
  assert.ok(fs.existsSync(path.join(dir, 'registro/nss_resolved_pair.csv')));
  assert.ok(fs.existsSync(path.join(dir, 'registro/nss_two_body_orbit_supp.csv')));
  // Variabilidad: solo la fuente marcada VARIABLE, en las tablas donde aparece.
  assert.deepEqual(leerCsv(path.join(dir, 'registro/vari_classifier_result.csv')).map(f => f.classifier_best_class_name), ['ECL']);
  assert.equal(leerCsv(path.join(dir, 'registro/vari_eclipsing_binary.csv')).length, 1);
  assert.equal(leerCsv(path.join(dir, 'registro/vari_cepheid.csv')).length, 0);
  assert.equal(gz('hipparcos2_best_neighbour_completa.csv.gz').length, 1);
  // Capa: todas las filas de ejemplo con G < 11,5, en orden de G.
  const capa = gz('gaia_dr4_1m.csv.gz');
  assert.deepEqual(capa.map(f => f.source_id), ['1000000000000000001', '1000000000000000002', '1000000000000000003',
    '1000000000000000004', '1000000000000000005', '1000000000000000006']);
  const fuentes = fs.readFileSync(path.join(dir, 'FUENTES.md'), 'utf8');
  for (const f of ['registro/dr3_neighbourhood.csv.gz', 'gaia_dr4_1m.csv.gz', 'bright_source_astrometry.csv']) {
    assert.match(fuentes, new RegExp(f.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
  }
});

test('Con varios servicios usa el siguiente si uno está saturado o no tiene la tabla', async () => {
  const saturado = await servidorTap({ saturadoHasta: 100000 });
  const sinHip = await servidorTap({ sinTablas: ['hipparcos2_best_neighbour'] });
  const completo = await servidorTap();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const r = await python(['descargar', 'hip', '--tap', [saturado.url, sinHip.url, completo.url].join(','), '--salida', dir, '--pausa', '0']);
  for (const s of [saturado, sinHip, completo]) s.server.close();
  assert.equal(r.codigo, 0, r.salida);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'partes', 'manifiesto.json'), 'utf8'));
  assert.deepEqual(m['dr3_neighbourhood.csv'].servicios, [sinHip.url]);
  assert.deepEqual(m['hipparcos2_best_neighbour.csv'].servicios, [completo.url]);
  assert.ok(sinHip.consultas.every(q => !/hipparcos2_best_neighbour/.test(q)), 'no pide una tabla que el servicio no tiene');
});

test('Si ningún servicio tiene la tabla, termina con código 3 sin pedirla', async () => {
  const sinHip = await servidorTap({ sinTablas: ['hipparcos2_best_neighbour'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const r = await python(['hip', '--tap', sinHip.url, '--salida', dir, '--pausa', '0']);
  sinHip.server.close();
  assert.equal(r.codigo, 3, r.salida);
  assert.equal(sinHip.consultas.length, 0);
});

test('variables sin el paso registro termina con código 2 y no consulta', async () => {
  const s1 = await servidorTap();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const r = await python(['variables', '--tap', s1.url, '--salida', dir, '--pausa', '0']);
  s1.server.close();
  assert.equal(r.codigo, 2, r.salida);
  assert.match(r.salida, /registro/);
  assert.equal(s1.consultas.length, 0);
});

test('El cruce suma las soluciones de las tablas suplementarias (*_supp)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  for (const n of fs.readdirSync(FIXTURES)) fs.copyFileSync(path.join(FIXTURES, n), path.join(dir, n));
  const [cab, fila] = fs.readFileSync(path.join(FIXTURES, 'nss_two_body_orbit.csv'), 'utf8').split('\n');
  const nueva = ['4000000000000000001', ...fila.split(',').slice(1)].join(',');
  fs.writeFileSync(path.join(dir, 'nss_two_body_orbit_supp.csv'), `${cab}\n${nueva}\n`);
  const sin = cargarDr4(FIXTURES), con = cargarDr4(dir);
  assert.equal(sin.orbitas.has('4000000000000000001'), false);
  assert.equal(con.orbitas.get('4000000000000000001').length, 1);
  assert.equal(con.orbitas.size, sin.orbitas.size + 1);
});

test('Un corte pasajero mientras el trabajo espera no lo abandona ni lo vuelve a pedir', async () => {
  const normal = await servidorTap();
  const d1 = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const r1 = await python(['descargar', '--tap', normal.url, '--salida', d1, '--pausa', '0']);
  normal.server.close();
  const cortes = await servidorTap({ faseFallaHasta: 3 });
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  const r2 = await python(['descargar', '--tap', cortes.url, '--salida', d2, '--pausa', '0', '--paralelo', '1']);
  cortes.server.close();
  assert.equal(r1.codigo, 0, r1.salida);
  assert.equal(r2.codigo, 0, r2.salida);
  assert.equal(cortes.consultas.length, normal.consultas.length);
  assert.equal(leerCsv(path.join(d2, 'nss_two_body_orbit.csv')).length, leerCsv(path.join(FIXTURES, 'nss_two_body_orbit.csv')).length);
});
