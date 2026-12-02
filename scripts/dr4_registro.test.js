import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parse } from 'csv-parse/sync';
import { paralajeUtil, veredictoDistancia, variabilidad, binaria, brillantesEnHoshi, revisarRegistro,
  cargarContextoRegistro, TABLAS_VARIABLES, SIN_ASTROMETRIA, porAmbas, wdsOptico } from './catalog/revision_registro_dr4.js';

// Revisión de todo el registro HSB con Gaia DR4. Usa los datos de EJEMPLO de scripts/fixtures/dr4 (valores
// inventados, source_id reales del registro) como si fueran la descarga del paso `registro`.
const FIXTURES = new URL('./fixtures/dr4/', import.meta.url).pathname;

test('Paralaje útil con la regla de fusion.js y veredicto de distancia', () => {
  const g = { parallax: '100', parallax_error: '0.5', phot_g_mean_mag: '8', ruwe: '1.0', unreliable_astrometry: 'false' };
  assert.equal(paralajeUtil(g).util, true);
  assert.equal(paralajeUtil({ ...g, parallax_error: '11' }).util, false);
  assert.equal(paralajeUtil({ ...g, phot_g_mean_mag: '3.5' }).util, false);
  assert.equal(paralajeUtil({ ...g, unreliable_astrometry: 'true' }).util, false);
  assert.match(paralajeUtil({ ...g, ruwe: '2.1' }).motivo, /RUWE/);
  assert.equal(paralajeUtil({ ...g, ruwe: '2.1' }).util, true);
  // RUWE vacía (DR4): se anota como una alta, salvo que la astrometría sea de una solución orbital.
  assert.match(paralajeUtil({ ...g, ruwe: '', astrometry_origin: 'gaia_source_environment' }).motivo, /sin RUWE.*cede/);
  assert.equal(paralajeUtil({ ...g, ruwe: '', astrometry_origin: 'nss_two_body_orbit' }).motivo, '');
  const p = paralajeUtil(g); // 10 pc
  assert.equal(veredictoDistancia(10.05, 'Gaia DR3', p), 'DR4 confirma (cambio < 1 %)');
  assert.equal(veredictoDistancia(10.3, 'Gaia DR3', p), 'DR4 ajusta 1–5 %');
  assert.equal(veredictoDistancia(10.8, 'Gaia DR3', p), 'DR4 ajusta 5–10 %');
  assert.equal(veredictoDistancia(12, 'Gaia DR3', p), 'DR4 cambia más de 10 %');
  assert.equal(veredictoDistancia(12, 'Hipparcos (van Leeuwen 2007)', p), 'DR4 da distancia de Gaia (hoy: Hipparcos (van Leeuwen 2007))');
  assert.equal(veredictoDistancia(12, 'Gaia DR3', paralajeUtil(null)), 'DR4 sin paralaje útil');
});

test('Variabilidad: clase del clasificador, período en días desde la frecuencia', () => {
  const vari = {
    clases: new Map([['1', [{ classifier_best_class_name: 'RR', classifier_best_class_prob: '0.4' }, { classifier_best_class_name: 'ECL', classifier_best_class_prob: '0.9' }]]]),
    tablas: { vari_eclipsing_binary: new Map([['1', [{ frequency: '0.5', derived_primary_ecl_depth: '0.2' }]]]) },
  };
  assert.deepEqual(variabilidad('1', { phot_variable_flag: 'VARIABLE' }, vari), { clase: 'ECL', tabla: 'vari_eclipsing_binary', periodo: 2, amplitud: 0.2 });
  assert.equal(variabilidad('2', { phot_variable_flag: 'VARIABLE' }, vari).clase, 'sin clase');
  assert.equal(variabilidad('3', { phot_variable_flag: 'NOT_AVAILABLE' }, vari).clase, '');
  assert.ok(TABLAS_VARIABLES.includes('vari_planetary_transit'));
  // Período largo: listas por término de Fourier; vale el primero y la amplitud (media) se duplica.
  const lpv = { clases: new Map(), tablas: { vari_long_period_variable: new Map([['4', [{ model_phot_frequency: '[0.004,0.008]', model_g_amplitude: '[0.3,0.1]' }]]]) } };
  assert.deepEqual(variabilidad('4', {}, lpv), { clase: 'long_period_variable', tabla: 'vari_long_period_variable', periodo: 250, amplitud: 0.6 });
  const lpvMal = { clases: new Map(), tablas: { vari_long_period_variable: new Map([['5', [{ model_phot_frequency: '[NaN]', model_g_amplitude: '' }]]]) } };
  assert.deepEqual(variabilidad('5', {}, lpvMal), { clase: 'long_period_variable', tabla: 'vari_long_period_variable', periodo: null, amplitud: null });
});

test('Binaria NSS: geometría completa solo con los seis elementos; masas solo dinámicas', () => {
  const completa = { solution_type: 'Orbital', period: '500', eccentricity: '0.3', inclination: '60', pos_ascending_node: '10', arg_periastron: '20', semi_major_axis: '5' };
  const nss = {
    orbitas: new Map([['1', [completa]], ['2', [{ ...completa, inclination: '' }]]]),
    pares: [{ source_id: '3', source_id_secondary: '1', solution_type: 'ResolvedPairAcceleration' }],
    masas: new Map([['1', [{ m1: '1.0', m2: '0.5', m1_ref: '' }]], ['2', [{ m1: '1.0', m2: '0.5', m1_ref: 'IsocLum' }]]]),
  };
  assert.deepEqual(binaria('1', nss), {
    nss_tipos: 'Orbital', nss_periodo_dias: 500, nss_geometria: 'completa', par_resuelto: 'ResolvedPairAcceleration', masas_dinamicas: 'm1 1.0, m2 0.5',
    nss_triple: '', nss_triple_periodos_dias: '', nss_aceleracion: '', nss_tendencia_vr: '', nss_vim: '', par_optico_sep_mas: '',
  });
  assert.equal(binaria('2', nss).nss_geometria, 'parcial');
  assert.equal(binaria('2', nss).masas_dinamicas, '');
  assert.equal(binaria('9', nss).nss_geometria, '');
});

test('Las más brillantes se encuentran en Hoshi por posición (llevada a J2000)', () => {
  // Estrella a 10 pc en RA 90°, Dec 0°, V = 1; en 2017,5 se movió 1000 mas/año × 17,5 años hacia el norte.
  const estrellas = [{ i: 7, n: 'Prueba', x: 0, y: 10, z: 0, d: 10, m: 1 }, { i: 8, n: 'Débil', x: 0, y: 10, z: 0, d: 10, m: 9 }];
  const fuentes = new Map([['7', { fuente_d: 'Hipparcos (van Leeuwen 2007)' }]]);
  const b = [{ source_id: '1', ref_epoch: '2017.5', ra: '90', dec: String(17.5 / 3600), pmra: '0', pmdec: '1000', parallax: '95', parallax_error: '0.5' }];
  const [r] = brillantesEnHoshi(b, estrellas, fuentes);
  assert.equal(r.hsb, 7);
  assert.equal(r.fuente_d, 'Hipparcos (van Leeuwen 2007)');
  assert.ok(r.sep_arcsec < 0.1);
  assert.equal(r.util, true);
  assert.equal(r.cambio_d, 0.053);
  // Sin movimiento propio en DR4: no se lleva a J2000; a 30″ se acepta y gana la más brillante, no la más cercana.
  const otra = { i: 9, n: 'Compañera', x: 0, y: 10, z: 0.000044, d: 10, m: 3 };
  const [s] = brillantesEnHoshi([{ source_id: '2', ref_epoch: '2017.5', ra: '90', dec: String(30 / 3600), pmra: '', pmdec: '', parallax: '' }], [...estrellas, otra], fuentes);
  assert.equal(s.hsb, 7);
  assert.ok(s.sep_arcsec > 20 && s.sep_arcsec < 40);
  assert.equal(s.util, false);
  const [lejos] = brillantesEnHoshi([{ source_id: '3', ref_epoch: '2017.5', ra: '90', dec: String(200 / 3600), pmra: '', pmdec: '' }], estrellas, fuentes);
  assert.equal(lejos.hsb, '');
});

test('Revisión del registro con la descarga de ejemplo', () => {
  const crudo = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  fs.mkdirSync(path.join(crudo, 'registro'));
  for (const n of fs.readdirSync(FIXTURES)) {
    if (n === 'dr3_neighbourhood.csv') fs.writeFileSync(path.join(crudo, 'registro', `${n}.gz`), zlib.gzipSync(fs.readFileSync(path.join(FIXTURES, n))));
    else if (n === 'bright_source_astrometry.csv') fs.copyFileSync(path.join(FIXTURES, n), path.join(crudo, n));
    else fs.copyFileSync(path.join(FIXTURES, n), path.join(crudo, 'registro', n));
  }
  const salida = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-'));
  const { filas, resumen } = revisarRegistro({ crudo, salida, ...cargarContextoRegistro() });
  assert.ok(filas.length > 100000, 'una fila por estrella del catálogo con Gaia DR3');
  const conDr4 = filas.filter(f => f.gaia_dr4);
  // 13 vecinos de ejemplo: 11 fuentes con contraparte; las dos de 506699870563323264 son una contraparte ambigua.
  assert.equal(conDr4.length, 11);
  assert.ok(filas.some(f => f.gaia_dr3 === '506699870563323264' && /^ambigua/.test(f.contraparte)));
  const variable = filas.find(f => f.gaia_dr4 === '6792171202995915520');
  assert.equal(variable.clase_variable, 'ECL');
  assert.equal(variable.periodo_dias, 4);
  assert.deepEqual(resumen.variables, { ECL: 1 });
  assert.equal(resumen.estrellas_con_gaia_dr3, filas.length);
  const csv = parse(zlib.gunzipSync(fs.readFileSync(path.join(salida, 'revision_registro.csv.gz'))).toString('utf8'), { columns: true });
  assert.equal(csv.length, filas.length);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(salida, 'resumen_registro.json'), 'utf8')).variables, { ECL: 1 });
});

test('Registro desde la copia de archivos de ESA: vecinos sin gaia_source no inventan distancias', () => {
  const crudo = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-crudo-'));
  fs.mkdirSync(path.join(crudo, 'registro'));
  for (const n of fs.readdirSync(FIXTURES)) {
    if (n === 'dr3_neighbourhood.csv') {
      // Solo las 6 columnas del vecino, como escribe `extraer_dr4_cdn.js registro`.
      const lineas = fs.readFileSync(path.join(FIXTURES, n), 'utf8').trim().split('\n').map(l => l.split(',').slice(0, 6).join(','));
      fs.writeFileSync(path.join(crudo, 'registro', `${n}.gz`), zlib.gzipSync(lineas.join('\n') + '\n'));
    } else if (/^nss_/.test(n)) fs.copyFileSync(path.join(FIXTURES, n), path.join(crudo, 'registro', n));
  }
  const salida = fs.mkdtempSync(path.join(os.tmpdir(), 'hoshi-dr4-'));
  const { filas } = revisarRegistro({ crudo, salida, ...cargarContextoRegistro() });
  const conDr4 = filas.filter(f => f.gaia_dr4);
  assert.equal(conDr4.length, 11);
  assert.ok(conDr4.every(f => f.veredicto_d === SIN_ASTROMETRIA && f.d_dr4 === '' && f.motivo === ''));
  assert.ok(conDr4.some(f => f.nss_tipos), 'las estrellas no simples sí se cruzan');
});

test('Triples, aceleraciones y pares ópticos; un par óptico con la separación de una compañera WDS se anota', () => {
  const nss = {
    orbitas: new Map(), masas: new Map(),
    pares: porAmbas([{ source_id: '3', source_id_secondary: '1', solution_type: 'ResolvedPairAcceleration' }]),
    triples: new Map([['1', [{ solution_type: 'SB1SB1', period: '12.5', period2: '900' }]]]),
    aceleraciones: new Map([['1', [{ solution_type: 'Acceleration9' }, { solution_type: 'Acceleration9' }]]]),
    tendencias: new Map([['2', [{ solution_type: 'TrendSB1' }]]]),
    vim: new Map(),
    opticos: porAmbas([{ source_id: '7', source_id_secondary: '1', separation: '5120.5' }]),
  };
  const b = binaria('1', nss);
  assert.equal(b.par_resuelto, 'ResolvedPairAcceleration');
  assert.equal(b.nss_triple, 'SB1SB1');
  assert.equal(b.nss_triple_periodos_dias, '12.5; 900');
  assert.equal(b.nss_aceleracion, 'Acceleration9');
  assert.equal(b.par_optico_sep_mas, '5120.5');
  assert.equal(binaria('2', nss).nss_tendencia_vr, 'TrendSB1');
  assert.equal(binaria('7', nss).par_optico_sep_mas, '5120.5');
  const sistema = { comps: [{ n: 'B', k: 'w', pair: 'STF 1', rho: 5000 }, { n: 'C', k: 'w', rho: 20000 }, { n: 'D', k: 'o', rho: 5100 }] };
  assert.equal(wdsOptico(sistema, [5120.5]), 'B (STF 1)');
  assert.equal(wdsOptico(sistema, [9000]), '');
  assert.equal(wdsOptico(undefined, [5120.5]), '');
});
