#!/usr/bin/env python3
"""Descarga de Gaia DR4 (TAP de ESA) para las estrellas de las listas de data/catalog/dr4 (pendiente G-01).

Uso, desde la raíz del repositorio:
    python3 scripts/catalog/descargar_dr4.py comprobar   # ¿existen las tablas y columnas que usa el cruce?
    python3 scripts/catalog/descargar_dr4.py descargar   # data/raw/gaia_dr4/*.csv y FUENTES.md

Opciones: --tap URL (servicio TAP; por omisión el de ESA), --esquema NOMBRE (por omisión gaiadr4),
--salida DIR (por omisión data/raw/gaia_dr4), --pausa SEGUNDOS entre lotes (por omisión 2). Si el archivo de ESA
no responde, sirve el espejo de ARI Heidelberg (--tap https://gaia.ari.uni-heidelberg.de/tap) cuando publique el
esquema gaiadr4.

Columnas tomadas del borrador del modelo de datos de DR4 publicado por ESA (versión del 20/05/2026, prepublicación
del 26/06/2026). ESA avisa de que puede cambiar: `comprobar` las compara con las del servicio antes de descargar.
Solo biblioteca estándar. No procesa ni modifica los datos recibidos.
"""
import csv
import datetime
import hashlib
import os
import sys
import time

from tap_comun import lotes, peticion, unir_csv

TAP_ESA = "https://gea.esac.esa.int/tap-server/tap"
LISTA_BINARIAS = "data/catalog/dr4/binarias_una_orbita.csv"
LISTA_DISTANCIAS = "data/catalog/dr4/distancias_no_aplicadas.csv"
LOTE = 400
PAUSA = 2

# Columnas por tabla (nombres del borrador del modelo de datos de DR4).
COLUMNAS = {
    "gaia_source": [
        "source_id", "ra", "dec", "ref_epoch", "parallax", "parallax_error", "parallax_over_error", "pmra", "pmdec",
        "ruwe", "phot_g_mean_mag", "bp_rp", "radial_velocity", "astrometry_origin", "unreliable_astrometry",
        "astrometric_params", "tentative_parallax_bias",
    ],
    "dr3_neighbourhood": [
        "source_id", "dr3_source_id", "angular_distance", "magnitude_difference", "proper_motion_propagation",
        "probable_match",
    ],
    "hipparcos2_best_neighbour": ["source_id", "original_ext_source_id", "angular_distance", "number_of_neighbours"],
    "nss_two_body_orbit": [
        "source_id", "solution_type", "significance", "flags", "parallax", "parallax_error", "period", "period_error",
        "t_periastron", "eccentricity", "eccentricity_error", "inclination", "arg_periastron", "pos_ascending_node",
        "semi_major_axis", "semi_major_axis_error", "mass_ratio", "mass_ratio_error", "semi_amplitude_primary",
        "semi_amplitude_secondary", "g_luminosity_ratio",
    ],
    "nss_resolved_pair": [
        "source_id", "source_id_secondary", "solution_type", "parallax", "parallax_error", "separation",
        "separation_au", "position_angle", "fractional_mass_from_acceleration", "total_mass_from_separation_au",
        "physical_flags", "efficiency", "astrometric_jitter",
    ],
    "nss_masses": [
        "source_id", "combination_method", "m1", "m1_lower", "m1_upper", "m2", "m2_lower", "m2_upper", "fluxratio",
        "m1_ref", "flag",
    ],
}


def opciones(argv):
    op = {"tap": TAP_ESA, "esquema": "gaiadr4", "salida": "data/raw/gaia_dr4", "pausa": str(PAUSA)}
    resto = []
    i = 0
    while i < len(argv):
        if argv[i] in ("--tap", "--esquema", "--salida", "--pausa"):
            op[argv[i][2:]] = argv[i + 1]
            i += 2
        else:
            resto.append(argv[i])
            i += 1
    return op, resto


def sincrona(op, consulta):
    datos = {"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": "csv", "QUERY": consulta}
    texto = peticion(op["tap"] + "/sync", datos)[0].decode("utf-8")
    if texto.lstrip().startswith("<"):
        # El archivo de ESA responde con HTML (mantenimiento) o VOTable de error en vez de CSV.
        raise RuntimeError("El servicio no devolvió CSV (¿archivo en mantenimiento o tabla inexistente?): "
                           + texto.strip()[:300])
    return texto


def filas_csv(texto):
    return list(csv.DictReader(texto.splitlines()))


# ---------------------------------------------------------------- comprobar

def comprobar(op):
    """Compara las columnas que usa el cruce con las que publica el servicio. Devuelve la lista de faltantes."""
    nombres = ",".join(f"'{op['esquema']}.{t}'" for t in COLUMNAS)
    texto = sincrona(op, "SELECT table_name, column_name FROM TAP_SCHEMA.columns WHERE table_name IN (" + nombres + ")")
    hay = {}
    for f in filas_csv(texto):
        tabla = f["table_name"].split(".")[-1]
        hay.setdefault(tabla, set()).add(f["column_name"].lower())
    faltan = []
    for tabla, cols in COLUMNAS.items():
        if tabla not in hay:
            print(f"  {op['esquema']}.{tabla}: NO EXISTE")
            faltan.append(f"{tabla} (tabla)")
            continue
        perdidas = [c for c in cols if c not in hay[tabla]]
        print(f"  {op['esquema']}.{tabla}: {len(hay[tabla])} columnas; "
              + ("todas las del cruce están" if not perdidas else "faltan " + ", ".join(perdidas)))
        faltan += [f"{tabla}.{c}" for c in perdidas]
    return faltan


# ---------------------------------------------------------------- descargar

def ids_de_listas():
    """(source_id de Gaia DR3, números HIP) de las dos listas, sin repetir."""
    dr3, hip = set(), set()
    with open(LISTA_BINARIAS, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            dr3.update(v for v in (r["primaria_gaia_dr3"], r["companera_gaia_dr3"]) if v)
            if r["primaria_hip"]:
                hip.add(r["primaria_hip"])
    with open(LISTA_DISTANCIAS, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            dr3.update(v for v in (r["gaia_dr3_lista"], r["gaia_dr3_registro"]) if v)
            if r["hip"]:
                hip.add(r["hip"])
    return sorted(dr3, key=int), sorted(hip, key=int)


def por_lotes(op, plantilla, ids, etiqueta):
    partes = []
    grupos = list(lotes(ids, LOTE))
    for n, grupo in enumerate(grupos, 1):
        partes.append(sincrona(op, plantilla.format(ids=",".join(grupo))))
        print(f"  {etiqueta}: lote {n}/{len(grupos)}", flush=True)
        if n < len(grupos):
            time.sleep(float(op["pausa"]))
    if not partes:
        return ",".join(COLUMNAS.get(etiqueta, ["source_id"])) + "\n", 0
    return unir_csv(partes)


def cols(alias, tabla, excluir=()):
    return ", ".join(f"{alias}.{c}" for c in COLUMNAS[tabla] if c not in excluir)


def consultas(esquema):
    e = esquema
    return {
        # Vecinos DR4 de cada source_id de DR3, con la astrometría DR4 (LEFT JOIN: el vecino puede no estar en
        # gaia_source, que en DR4 es solo el subconjunto de calidad alta).
        "dr3_neighbourhood": (
            "SELECT " + cols("n", "dr3_neighbourhood") + ", " + cols("g", "gaia_source", ("source_id",))
            + f" FROM {e}.dr3_neighbourhood AS n LEFT JOIN {e}.gaia_source AS g ON g.source_id = n.source_id"
            " WHERE n.dr3_source_id IN ({ids})"
        ),
        "hipparcos2_best_neighbour": (
            "SELECT " + cols("h", "hipparcos2_best_neighbour") + ", " + cols("g", "gaia_source", ("source_id",))
            + f" FROM {e}.hipparcos2_best_neighbour AS h LEFT JOIN {e}.gaia_source AS g ON g.source_id = h.source_id"
            " WHERE h.original_ext_source_id IN ({ids})"
        ),
        "nss_two_body_orbit": "SELECT " + cols("t", "nss_two_body_orbit")
        + f" FROM {e}.nss_two_body_orbit AS t WHERE t.source_id IN ({{ids}})",
        "nss_resolved_pair": "SELECT " + cols("p", "nss_resolved_pair")
        + f" FROM {e}.nss_resolved_pair AS p WHERE p.source_id IN ({{ids}}) OR p.source_id_secondary IN ({{ids}})",
        "nss_masses": "SELECT " + cols("m", "nss_masses") + f" FROM {e}.nss_masses AS m WHERE m.source_id IN ({{ids}})",
    }


def sha256(ruta):
    h = hashlib.sha256()
    with open(ruta, "rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


def descargar(op):
    os.makedirs(op["salida"], exist_ok=True)
    dr3, hip = ids_de_listas()
    print(f"ids de Gaia DR3: {len(dr3)}; HIP: {len(hip)}")
    q = consultas(op["esquema"])
    hecho = []

    def guardar(nombre, texto, filas, consulta, n_ids):
        ruta = os.path.join(op["salida"], f"{nombre}.csv")
        with open(ruta, "w", encoding="utf-8", newline="") as f:
            f.write(texto)
        hecho.append((nombre, filas, n_ids, consulta, ruta))
        print(f"  -> {ruta}: {filas} filas")

    inicio = datetime.datetime.now().astimezone()
    texto, filas = por_lotes(op, q["dr3_neighbourhood"], dr3, "dr3_neighbourhood")
    guardar("dr3_neighbourhood", texto, filas, q["dr3_neighbourhood"], len(dr3))
    dr4 = {r["source_id"] for r in filas_csv(texto) if r["source_id"]}
    texto, filas = por_lotes(op, q["hipparcos2_best_neighbour"], hip, "hipparcos2_best_neighbour")
    guardar("hipparcos2_best_neighbour", texto, filas, q["hipparcos2_best_neighbour"], len(hip))
    dr4 |= {r["source_id"] for r in filas_csv(texto) if r["source_id"]}
    dr4 = sorted(dr4, key=int)
    print(f"source_id de DR4 encontrados: {len(dr4)}")
    for tabla in ("nss_two_body_orbit", "nss_resolved_pair", "nss_masses"):
        texto, filas = por_lotes(op, q[tabla], dr4, tabla)
        guardar(tabla, texto, filas, q[tabla], len(dr4))
    fin = datetime.datetime.now().astimezone()

    lineas = [
        "# Fuentes de `data/raw/gaia_dr4`", "",
        f"Descarga hecha con `python3 scripts/catalog/descargar_dr4.py descargar` entre {inicio:%Y-%m-%d %H:%M:%S}"
        f" y {fin:%H:%M:%S} (zona {inicio:%z}), Python {sys.version.split()[0]}. Datos crudos tal como los entrega"
        " el servicio; solo se unen los lotes bajo una única cabecera.", "",
        f"Servicio: `{op['tap']}`, esquema `{op['esquema']}`, acceso anónimo, `/sync`, `LANG=ADQL`, `FORMAT=csv`,"
        f" lotes de hasta {LOTE} identificadores.", "",
        "Identificadores: los source_id de Gaia DR3 y los HIP de `" + LISTA_BINARIAS + "` y `" + LISTA_DISTANCIAS
        + "`; las tablas NSS se piden con los source_id de DR4 que devuelven las dos primeras consultas.", "",
        "| Archivo | Identificadores pedidos | Filas | sha256 |", "| --- | ---: | ---: | --- |",
    ]
    for nombre, filas, n_ids, _, ruta in hecho:
        lineas.append(f"| `{nombre}.csv` | {n_ids} | {filas} | `{sha256(ruta)}` |")
    lineas += ["", "## Consultas (`{ids}` es la lista del lote)", ""]
    for nombre, _, _, consulta, _ in hecho:
        lineas += [f"### `{nombre}.csv`", "", "```sql", consulta, "```", ""]
    with open(os.path.join(op["salida"], "FUENTES.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lineas))
    print("FUENTES.md escrito")


def main(argv):
    op, resto = opciones(argv)
    if resto == ["comprobar"]:
        faltan = comprobar(op)
        if faltan:
            print("Faltan columnas: ajustar COLUMNAS en este script y el cruce antes de descargar.")
            return 1
        print("Todo lo que usa el cruce está publicado.")
        return 0
    if resto == ["descargar"]:
        descargar(op)
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except RuntimeError as err:
        print("ERROR:", err)
        sys.exit(3)
