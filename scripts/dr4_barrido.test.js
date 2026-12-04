import test from 'node:test';
import assert from 'node:assert/strict';
import { contar, sumar, redondear, CORTES_PC } from './catalog/barrer_dr4_gaia_source.js';

// Recorrido de la tabla principal de Gaia DR4: conteos por archivo y columnas básicas. Datos inventados.

test('Conteos de un trozo de GaiaSource con la regla de distancias de Hoshi', () => {
  const col = {
    parallax: [10, 0.5, 2, null, 20, 1],
    parallax_error: [0.1, 0.2, 0.1, null, 0.5, 0.01],
    ruwe: [1.0, 1.0, 2.0, null, null, null],
    phot_g_mean_mag: [12, 18, 14, 20, 3, 15],
    astrometry_origin: ['all_source_astrometry', '', '', '', 'all_source_astrometry', 'nss_two_body_orbit'],
    radial_velocity: [5, null, null, null, -3, null],
  };
  const c = contar(col, 6);
  assert.equal(c.filas, 6);
  assert.equal(c.con_paralaje, 5);
  assert.equal(c.poe5, 4); // paralaje/error 100, 2,5 (no), 20, 40 y 100
  assert.equal(c.poe10, 4);
  // RUWE 2 no pasa; G 3 no pasa; RUWE vacía vale solo con órbita.
  assert.equal(c.poe10_regla, 2);
  assert.equal(c.con_rv, 2);
  assert.equal(c.poe10_pc.length, CORTES_PC.length + 1);
  assert.deepEqual(c.poe10_pc, [1, 1, 1, 1, 0, 0]); // 50 pc; 100 pc (el corte va al tramo siguiente); 500; 1000
  const t = sumar([c, c]);
  assert.equal(t.poe10, 8);
  assert.deepEqual(t.poe10_pc, [2, 2, 2, 2, 0, 0]);
});

test('Columnas básicas redondeadas sin tocar el identificador ni los vacíos', () => {
  const f = redondear({ source_id: 34361129088n, ra: 45.004332612345, parallax: 3.052412345, teff: 3541.7, radial_velocity: null, astrometry_origin: 'x' });
  assert.equal(f.source_id, 34361129088n);
  assert.equal(f.ra, 45.0043326);
  assert.equal(f.parallax, 3.0524);
  assert.equal(f.teff, 3542);
  assert.equal(f.radial_velocity, null);
  assert.equal(f.astrometry_origin, 'x');
});
