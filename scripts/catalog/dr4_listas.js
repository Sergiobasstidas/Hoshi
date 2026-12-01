// scripts/catalog/dr4_listas.js
// Listas de trabajo para Gaia DR4 (pendiente G-01): qué estrellas de Hoshi hay que mirar de nuevo cuando salga.
//  - data/catalog/dr4/binarias_una_orbita.csv: órbitas de ORB6 que se dibujan con una sola elipse (sin reparto de
//    masas), con el source_id de Gaia DR3 de la primaria y, si es una estrella del catálogo, de la compañera.
//  - data/catalog/dr4/distancias_no_aplicadas.csv: las estrellas cuya distancia discrepa de Gaia DR3 en más de un 10 %
//    y no se corrigió (`noAplicadas` de distance_corrections.json), con el Gaia de entonces y el del registro HSB de hoy.
// Sin red. No cambia el catálogo. Uso: node scripts/catalog/dr4_listas.js

import fs from 'node:fs';
import zlib from 'node:zlib';
import { parse } from 'csv-parse/sync';

const SISTEMAS = './data/processed/star_systems.json';
const ESTRELLAS = './data/processed/stars_15pc.json';
const REGISTRO = './data/catalog/hsb_registro.csv';
const FUENTES = './data/catalog/hsb_fuentes.csv.gz';
const CORRECCIONES = './data/catalog/distance_corrections.json';
export const DIR_DR4 = './data/catalog/dr4';
export const LISTA_BINARIAS = `${DIR_DR4}/binarias_una_orbita.csv`;
export const LISTA_DISTANCIAS = `${DIR_DR4}/distancias_no_aplicadas.csv`;

export const COLUMNAS_BINARIAS = ['sistema_hsb', 'wds', 'par', 'componente', 'ancla', 'primaria_hsb', 'primaria_hip',
  'primaria_gaia_dr3', 'companera_hsb', 'companera_gaia_dr3', 'p_dias', 'a_ua', 'a_arcsec', 'e', 'grado_orb6',
  'ref_orb6', 'masa_total', 'd_hoshi', 'fuente_d', 'v1', 'v2'];
export const COLUMNAS_DISTANCIAS = ['hsb', 'nombre', 'hip', 'gaia_dr3_lista', 'gaia_dr3_registro', 'd_hoshi',
  'fuente_d', 'd_antes', 'fuente_antes', 'd_gaia_dr3', 'discrepancia_dr3', 'motivo_dr3'];

const vacio = v => (v === undefined || v === null ? '' : v);
const celda = v => {
  const s = String(vacio(v));
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const aCsv = (columnas, filas) =>
  [columnas.join(','), ...filas.map(f => columnas.map(c => celda(f[c])).join(','))].join('\n') + '\n';

// Órbitas sin reparto de masas (sin m1/m2), con la estrella del catálogo en la que se anclan.
export function binariasUnaOrbita(sistemas, { registro, estrellas, fuentes }) {
  const filas = [];
  for (const [clave, s] of Object.entries(sistemas)) {
    const nombres = new Set(s.comps.map(c => c.n));
    for (const c of s.comps) {
      if (c.k !== 'o' || c.m1 !== undefined) continue;
      // La raíz del sistema es la estrella `clave`; un ancla interior (B de un B,C) es la compañera con ese nombre.
      const ancla = nombres.has(c.of) ? s.comps.find(x => x.n === c.of)?.cid : Number(clave);
      const raiz = estrellas.get(Number(clave));
      const prim = ancla ? registro.get(String(ancla)) : undefined;
      const comp = c.cid ? registro.get(String(c.cid)) : undefined;
      filas.push({
        sistema_hsb: clave, wds: s.wds, par: c.pair, componente: c.n, ancla: c.of, primaria_hsb: vacio(ancla),
        primaria_hip: prim?.hip, primaria_gaia_dr3: prim?.gaia_dr3, companera_hsb: c.cid, companera_gaia_dr3: comp?.gaia_dr3,
        p_dias: c.p, a_ua: c.a, a_arcsec: raiz?.d ? +(c.a / raiz.d).toPrecision(6) : '', e: c.e, grado_orb6: c.grade,
        ref_orb6: c.ref, masa_total: c.mass, d_hoshi: raiz?.d, fuente_d: fuentes.get(clave)?.fuente_d, v1: c.v1, v2: c.v,
      });
    }
  }
  return filas;
}

export function distanciasNoAplicadas(correcciones, { registro, estrellas, fuentes }) {
  return correcciones.noAplicadas.map(x => {
    const r = registro.get(String(x.i));
    return {
      hsb: x.i, nombre: x.n, hip: r?.hip, gaia_dr3_lista: x.gaia, gaia_dr3_registro: r?.gaia_dr3,
      d_hoshi: estrellas.get(x.i)?.d, fuente_d: fuentes.get(String(x.i))?.fuente_d, d_antes: x.dAnterior,
      fuente_antes: x.fuenteAnterior, d_gaia_dr3: +x.dGaia.toFixed(4), discrepancia_dr3: x.discrepancia, motivo_dr3: x.motivo,
    };
  });
}

export function cargarContexto() {
  const leer = (texto) => parse(texto, { columns: true, skip_empty_lines: true });
  const registro = new Map(leer(fs.readFileSync(REGISTRO, 'utf8')).map(r => [r.hsb, r]));
  const fuentes = new Map(leer(zlib.gunzipSync(fs.readFileSync(FUENTES)).toString('utf8')).map(r => [r.hsb, r]));
  const estrellas = new Map(JSON.parse(fs.readFileSync(ESTRELLAS, 'utf8')).map(s => [s.i, s]));
  return { registro, fuentes, estrellas };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ctx = cargarContexto();
  const binarias = binariasUnaOrbita(JSON.parse(fs.readFileSync(SISTEMAS, 'utf8')), ctx);
  const distancias = distanciasNoAplicadas(JSON.parse(fs.readFileSync(CORRECCIONES, 'utf8')), ctx);
  fs.mkdirSync(DIR_DR4, { recursive: true });
  fs.writeFileSync(LISTA_BINARIAS, aCsv(COLUMNAS_BINARIAS, binarias));
  fs.writeFileSync(LISTA_DISTANCIAS, aCsv(COLUMNAS_DISTANCIAS, distancias));
  const con = (filas, col) => filas.filter(f => f[col]).length;
  console.log(`${LISTA_BINARIAS}: ${binarias.length} órbitas; primaria con Gaia DR3 ${con(binarias, 'primaria_gaia_dr3')},`
    + ` con HIP ${con(binarias, 'primaria_hip')}; compañera del catálogo ${con(binarias, 'companera_hsb')}`);
  console.log(`${LISTA_DISTANCIAS}: ${distancias.length} estrellas; Gaia del registro distinto del de la lista`
    + ` ${distancias.filter(f => f.gaia_dr3_registro !== f.gaia_dr3_lista).length}, sin Gaia en el registro ${distancias.filter(f => !f.gaia_dr3_registro).length}`);
}
