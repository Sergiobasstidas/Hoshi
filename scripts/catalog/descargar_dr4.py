#!/usr/bin/env python3
"""Descarga de Gaia DR4 para Hoshi (pendiente G-01 y revisión del catálogo HSB).

Uso, desde la raíz del repositorio:
    python3 scripts/catalog/descargar_dr4.py comprobar   # ¿qué servicio tiene las tablas y columnas que se piden?
    python3 scripts/catalog/descargar_dr4.py descargar   # listas de data/catalog/dr4 → data/raw/gaia_dr4/*.csv
    python3 scripts/catalog/descargar_dr4.py brillantes  # bright_source_astrometry completa (las ~50 más brillantes)
    python3 scripts/catalog/descargar_dr4.py registro    # todos los Gaia DR3 del registro HSB y de CNS5
    python3 scripts/catalog/descargar_dr4.py variables   # periodos y clases de las estrellas del registro variables en DR4
    python3 scripts/catalog/descargar_dr4.py capa        # equivalente DR4 de la capa del millón (gaia_dr3_1m)
    python3 scripts/catalog/descargar_dr4.py hip         # cruce con Hipparcos de DR4 (las listas y la tabla completa)
    python3 scripts/catalog/descargar_dr4.py todo        # los pasos anteriores, en ese orden

Opciones: --tap auto|esa|ari|aip|URL, o varios separados por comas (por omisión auto: el archivo de ESA y, si está
saturado o no tiene la tabla, los espejos de ARI Heidelberg y AIP Potsdam), --esquema NOMBRE (gaiadr4), --salida DIR (data/raw/gaia_dr4),
--modo async|sync (async), --sin-subida (listas IN (...) en vez de subir los identificadores con TAP_UPLOAD),
--lote N (identificadores por consulta: 70000 con subida, 400 con IN), --paralelo N (trabajos a la vez, 3),
--pausa SEGUNDOS entre trabajos (2), --espera-max MINUTOS por trabajo en cola (240).

Antes de usar un servicio se leen sus tablas y columnas con VOSI (GET <tap>/tables, que no hace fila) y, si eso
falla, con TAP_SCHEMA. Cada lote se guarda en <salida>/partes/ apenas llega: si los servicios están saturados, el
script termina con código 3 y al volver a correrlo sigue donde quedó. Cada archivo terminado queda anotado en
<salida>/FUENTES.md con el servicio, la fecha, la consulta, el número de filas y el sha256.

Códigos de salida: 0 bien; 1 faltan columnas en todos los servicios; 2 uso; 3 servicios saturados o sin red
(reintentar más tarde); 4 consulta rechazada.

Las tablas de estrellas no simples se piden junto con sus tablas suplementarias (*_supp), que traen soluciones que
faltaban en la principal. Columnas tomadas del borrador del modelo de datos de DR4 publicado por ESA (versión del
20/05/2026, prepublicación del 26/06/2026) y del esquema que publica el espejo de ARI el 2/12/2026. Solo biblioteca
estándar. No procesa ni modifica los datos recibidos.
"""
import concurrent.futures
import csv
import datetime
import gzip
import hashlib
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET

from tap_comun import AGENTE, lotes, unir_csv

SERVICIOS = {
    "esa": "https://gea.esac.esa.int/tap-server/tap",
    "ari": "https://gaia.ari.uni-heidelberg.de/tap",
    "aip": "https://gaia.aip.de/tap",
}
LISTA_BINARIAS = "data/catalog/dr4/binarias_una_orbita.csv"
LISTA_DISTANCIAS = "data/catalog/dr4/distancias_no_aplicadas.csv"
REGISTRO = "data/catalog/hsb_registro.csv"
CNS5 = "data/raw/cns5/cns5_main.csv"
LOTE_IN = 400          # identificadores por consulta con IN (...)
LOTE_SUBIDA = 70000    # identificadores por tabla subida
MAXREC = "5000000"
PAUSA = 2
# Tramos de G de la capa del millón (los mismos que gaia_dr3_1m, más uno por si DR4 tiene menos estrellas útiles).
TRAMOS_CAPA = [-5, 8, 9, 9.5, 10, 10.25, 10.5, 10.75, 11, 11.25, 11.5]
FILAS_CAPA = 1150000

# Columnas por tabla (nombres del borrador del modelo de datos de DR4).
COLUMNAS = {
    "gaia_source": [
        "source_id", "ra", "dec", "ref_epoch", "parallax", "parallax_error", "parallax_over_error", "pmra",
        "pmra_error", "pmdec", "pmdec_error", "ruwe", "phot_g_mean_mag", "bp_rp", "radial_velocity",
        "radial_velocity_error", "has_systemic_rv", "astrometry_origin", "unreliable_astrometry", "astrometric_params",
        "tentative_parallax_bias", "phot_bp_mean_mag", "phot_rp_mean_mag", "unreliable_g_photometry", "phot_variable_flag",
        "phot_variable_best_class", "vbroad", "vbroad_error", "teff", "logg", "mh", "ap_origin",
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
    "bright_source_astrometry": [
        "source_id", "matched_source_id", "ref_epoch", "ra", "dec", "parallax", "parallax_error", "pmra", "pmdec",
        "ruwe", "astrometric_params", "visibility_periods_used", "astrometric_excess_noise",
    ],
}
# Las tablas *_supp traen soluciones que faltaban en la tabla principal; tienen sus mismas columnas.
for _t in ("nss_two_body_orbit", "nss_resolved_pair", "nss_masses"):
    COLUMNAS[_t + "_supp"] = COLUMNAS[_t]
# Variabilidad: solo para las estrellas del registro que DR4 marca como variables (phot_variable_flag).
VARIABLES = {
    "vari_classifier_result": ["source_id", "classifier_name", "classifier_best_class_name", "classifier_best_class_prob"],
    "vari_cepheid": ["source_id", "pf", "pf_error", "p1_o", "peak_to_peak_g", "type_best_classification",
                     "mode_best_classification", "reference_time_g"],
    "vari_rrlyrae": ["source_id", "pf", "pf_error", "p1_o", "peak_to_peak_g", "best_classification", "reference_time_g"],
    "vari_eclipsing_binary": ["source_id", "frequency", "frequency_error", "reference_time", "derived_primary_ecl_depth",
                              "derived_primary_ecl_duration", "derived_secondary_ecl_depth", "derived_secondary_ecl_phase",
                              "model_type", "global_ranking"],
    "vari_long_period_variable": ["source_id", "model_phot_frequency", "model_phot_frequency_error", "model_g_amplitude",
                                  "model_g_mean_mag", "model_reference_time", "chemical_type", "score_lpv"],
    "vari_rotation_modulation": ["source_id", "best_rotation_period", "best_rotation_period_error", "max_fit_amplitude"],
    "vari_planetary_transit": ["source_id", "transit_period", "transit_depth", "transit_duration",
                               "transit_reference_time", "num_in_transit"],
    "vari_compact_companion": ["source_id", "period", "period_error", "mod_min_mass_ratio"],
    "vari_flaring_star": ["source_id", "num_flares"],
}
COLUMNAS.update(VARIABLES)
COLUMNAS_CAPA = ["source_id", "ra", "dec", "ref_epoch", "parallax", "parallax_over_error", "pmra", "pmdec",
                 "phot_g_mean_mag", "bp_rp", "astrometry_origin", "unreliable_astrometry"]


class Ocupado(Exception):
    """El servicio está saturado, en mantenimiento o sin red: reintentar más tarde."""


class Rechazada(Exception):
    """El servicio rechazó la consulta (error de sintaxis, tabla o columna inexistente...)."""


class Uso(Exception):
    """Falta un paso anterior o un archivo de entrada."""


SATURADO = re.compile(r"maximum number of jobs|too busy|maintenance|try (again )?later|temporarily|overload"
                      r"|service unavailable|no connection available|queue", re.I)


def opciones(argv):
    op = {"tap": "auto", "esquema": "gaiadr4", "salida": "data/raw/gaia_dr4", "pausa": str(PAUSA), "modo": "async",
          "espera-max": "240", "subida": True, "lote": "", "paralelo": "3"}
    resto = []
    i = 0
    while i < len(argv):
        if argv[i] in ("--tap", "--esquema", "--salida", "--pausa", "--modo", "--espera-max", "--lote", "--paralelo"):
            op[argv[i][2:]] = argv[i + 1]
            i += 2
        elif argv[i] == "--sin-subida":
            op["subida"] = False
            i += 1
        else:
            resto.append(argv[i])
            i += 1
    return op, resto


def servicios(op):
    """[(nombre, url)] en orden de preferencia. --tap acepta auto, un nombre, una URL o varios separados por comas."""
    if op["tap"] == "auto":
        return list(SERVICIOS.items())
    out = []
    for parte in op["tap"].split(","):
        out.append((parte, SERVICIOS[parte]) if parte in SERVICIOS else (parte.rstrip("/"), parte.rstrip("/")))
    return out


# ---------------------------------------------------------------- transporte

def http(url, campos=None, archivo=None, limite=900):
    """POST (con campos) o GET. `archivo` = (nombre, bytes) se sube como multipart. Devuelve (código, cuerpo, url)."""
    cabeceras = {"User-Agent": AGENTE}
    datos = None
    if archivo is not None:
        limite_mp = "--" + uuid.uuid4().hex
        datos = b""
        for k, v in campos.items():
            datos += f'--{limite_mp}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
        nombre, contenido = archivo
        datos += (f'--{limite_mp}\r\nContent-Disposition: form-data; name="{nombre}"; filename="{nombre}.xml"\r\n'
                  "Content-Type: application/x-votable+xml\r\n\r\n").encode() + contenido + f"\r\n--{limite_mp}--\r\n".encode()
        cabeceras["Content-Type"] = f"multipart/form-data; boundary={limite_mp}"
    elif campos is not None:
        datos = urllib.parse.urlencode(campos).encode()
    try:
        req = urllib.request.Request(url, data=datos, headers=cabeceras)
        with urllib.request.urlopen(req, timeout=limite) as r:
            return r.status, r.read(), r.geturl()
    except urllib.error.HTTPError as err:
        return err.code, err.read(), url
    except Exception as err:  # red, tiempo agotado, conexión cortada
        raise Ocupado(f"sin respuesta de {url}: {err!r}")


class _SinRedireccion(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def borrar_trabajo(url):
    """Borra un trabajo UWS sin seguir la redirección a la lista de trabajos (que puede ser enorme)."""
    abridor = urllib.request.build_opener(_SinRedireccion)
    req = urllib.request.Request(url, data=urllib.parse.urlencode({"ACTION": "DELETE"}).encode(),
                                 headers={"User-Agent": AGENTE})
    try:
        abridor.open(req, timeout=60).close()
    except Exception:  # 303 esperado, o el servicio ya lo borró
        pass


def cabecera_de(consulta):
    """Nombres de columna de un SELECT (para un resultado vacío)."""
    lista = re.match(r"\s*SELECT\s+(.*?)\s+FROM\s", consulta, re.S | re.I).group(1)
    return [c.strip().split(" ")[-1].split(".")[-1] for c in lista.split(",")]


def texto_de(cuerpo):
    return cuerpo.decode("utf-8", "replace")


def resumen(cuerpo):
    t = re.sub(r"(?is)<(style|script)\b.*?</\1>", " ", texto_de(cuerpo))
    t = re.sub(r"<[^>]+>", " ", t)
    return re.sub(r"\s+", " ", t).strip()[:400]


def revisar(codigo, cuerpo, donde):
    """Clasifica una respuesta de error. No vuelve si es un error."""
    if codigo in (429, 500, 502, 503, 504) or SATURADO.search(resumen(cuerpo)):
        raise Ocupado(f"{donde}: HTTP {codigo}: {resumen(cuerpo)}")
    raise Rechazada(f"{donde}: HTTP {codigo}: {resumen(cuerpo)}")


def es_csv(cuerpo):
    return not texto_de(cuerpo[:200]).lstrip().startswith("<")


def votable(columna, tipo, valores):
    filas = "".join(f"<TR><TD>{v}</TD></TR>" for v in valores)
    return ('<?xml version="1.0"?><VOTABLE version="1.3" xmlns="http://www.ivoa.net/xml/VOTable/v1.3">'
            f'<RESOURCE><TABLE name="ids"><FIELD name="{columna}" datatype="{tipo}"/>'
            f"<DATA><TABLEDATA>{filas}</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>").encode("utf-8")


def ejecutar(tap, consulta, op, subida=None):
    """Corre una consulta ADQL y devuelve el CSV. `subida` = (columna, tipo, valores) para TAP_UPLOAD.ids."""
    campos = {"REQUEST": "doQuery", "LANG": "ADQL", "FORMAT": "csv", "MAXREC": MAXREC, "QUERY": consulta}
    archivo = None
    if subida is not None:
        campos["UPLOAD"] = "ids,param:ids"
        archivo = ("ids", votable(*subida))
    if op["modo"] == "sync":
        codigo, cuerpo, _ = http(tap + "/sync", campos, archivo)
        if codigo != 200 or not es_csv(cuerpo):
            revisar(codigo, cuerpo, "sync")
        return texto_de(cuerpo)
    campos["PHASE"] = "RUN"
    codigo, cuerpo, url = http(tap + "/async", campos, archivo)
    if codigo not in (200, 201, 303):
        revisar(codigo, cuerpo, "async")
    if url.rstrip("/").endswith("/async"):
        m = re.search(r"<uws:jobId>([^<]+)</uws:jobId>", texto_de(cuerpo))
        if not m:
            revisar(codigo, cuerpo, "async (sin trabajo)")
        url = tap + "/async/" + m.group(1)
    try:
        inicio, espera = time.time(), 2
        while True:
            try:
                codigo, cuerpo, _ = http(url + "/phase", limite=120)
            except Ocupado:  # corte pasajero mientras el trabajo espera: se sigue esperando, sin perder el turno
                codigo, cuerpo = 0, b""
            fase = texto_de(cuerpo).strip() if codigo == 200 else ""
            if fase == "COMPLETED":
                break
            if fase in ("ERROR", "ABORTED"):
                _, detalle, _ = http(url + "/error", limite=120)
                if SATURADO.search(resumen(detalle)):
                    raise Ocupado(f"trabajo {url}: {resumen(detalle)}")
                raise Rechazada(f"trabajo {url} terminó en {fase}: {resumen(detalle)}")
            if codigo not in (0, 200, 502, 503, 504):
                revisar(codigo, cuerpo, f"fase de {url}")
            if time.time() - inicio > float(op["espera-max"]) * 60:
                http(url + "/phase", {"PHASE": "ABORT"}, limite=120)
                raise Ocupado(f"trabajo {url} sigue en {fase or 'cola'} tras {op['espera-max']} min")
            time.sleep(espera)
            espera = min(30, espera + 2)
        for intento in range(6):  # el resultado ya está hecho: vale la pena insistir antes de soltarlo
            try:
                codigo, cuerpo, _ = http(url + "/results/result")
            except Ocupado:
                codigo, cuerpo = 0, b""
            if codigo == 200 and es_csv(cuerpo):
                return texto_de(cuerpo)
            if codigo not in (0, 502, 503, 504):
                revisar(codigo, cuerpo, f"resultado de {url}")
            time.sleep(min(60, 5 * (intento + 1)))
        raise Ocupado(f"resultado de {url}: sin respuesta tras 6 intentos")
    finally:
        borrar_trabajo(url)  # libera su lugar en la cola de los usuarios anónimos


def filas_csv(texto):
    return list(csv.DictReader(texto.splitlines()))


# ---------------------------------------------------------------- qué tablas tiene cada servicio

def tablas_vosi(cuerpo):
    """{esquema.tabla: [columnas]} de un documento VOSI tableset."""
    out = {}
    raiz = ET.fromstring(cuerpo)
    for el in raiz.iter():
        if el.tag.split("}")[-1] != "table":
            continue
        nombre, columnas = None, []
        for hijo in el:
            etiqueta = hijo.tag.split("}")[-1]
            if etiqueta == "name":
                nombre = (hijo.text or "").strip()
            elif etiqueta == "column":
                for k in hijo:
                    if k.tag.split("}")[-1] == "name":
                        columnas.append((k.text or "").strip().lower())
        if nombre:
            out[nombre] = columnas
    return out


def columnas_publicadas(tap, op):
    """{tabla: set(columnas)} del esquema DR4 del servicio: VOSI primero (no hace fila), TAP_SCHEMA si falla."""
    e = op["esquema"]
    lista = ",".join(f"{e}.{t}" for t in COLUMNAS)
    try:
        codigo, cuerpo, _ = http(f"{tap}/tables?tables={lista}", limite=300)
        if codigo == 200 and cuerpo.lstrip().startswith(b"<"):
            hay = {k.split(".")[-1]: set(v) for k, v in tablas_vosi(cuerpo).items() if k.startswith(e + ".")}
            if hay:
                return hay
    except (Ocupado, ET.ParseError):
        pass
    nombres = ",".join(f"'{e}.{t}'" for t in COLUMNAS)
    corta = dict(op, **{"espera-max": str(min(float(op["espera-max"]), 10))})  # no retener a los demás hilos
    texto = ejecutar(tap, "SELECT table_name, column_name FROM TAP_SCHEMA.columns WHERE table_name IN ("
                     + nombres + ")", corta)
    hay = {}
    for f in filas_csv(texto):
        hay.setdefault(f["table_name"].split(".")[-1], set()).add(f["column_name"].lower())
    return hay


def faltantes(hay, tablas=None):
    faltan = []
    for tabla, columnas in COLUMNAS.items():
        if tablas is not None and tabla not in tablas:
            continue
        if tabla not in hay:
            faltan.append(f"{tabla} (tabla)")
        else:
            faltan += [f"{tabla}.{c}" for c in columnas if c not in hay[tabla]]
    return faltan


def comprobar(op):
    respondieron = 0
    alguno_completo = False
    for nombre, tap in servicios(op):
        print(f"{nombre} ({tap}):")
        try:
            hay = columnas_publicadas(tap, op)
        except Ocupado as err:
            print(f"  saturado: {err}")
            continue
        respondieron += 1
        for tabla, columnas in COLUMNAS.items():
            if tabla not in hay:
                print(f"  {op['esquema']}.{tabla}: NO EXISTE")
                continue
            perdidas = [c for c in columnas if c not in hay[tabla]]
            print(f"  {op['esquema']}.{tabla}: {len(hay[tabla])} columnas; "
                  + ("están todas las pedidas" if not perdidas else "faltan " + ", ".join(perdidas)))
        alguno_completo |= not faltantes(hay)
    if not respondieron:
        raise Ocupado("ningún servicio respondió")
    if alguno_completo:
        print("Hay al menos un servicio con todo lo que se pide.")
        return 0
    print("Ningún servicio tiene todo: cada paso usa el que tenga sus tablas (ver arriba).")
    return 1


# ---------------------------------------------------------------- manifiesto y FUENTES.md

def sha256(ruta):
    h = hashlib.sha256()
    with open(ruta, "rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


_CANDADO = threading.Lock()


def manifiesto(op):
    ruta = os.path.join(op["salida"], "partes", "manifiesto.json")
    if os.path.exists(ruta):
        with open(ruta, encoding="utf-8") as f:
            return json.load(f)
    return {}


def registrar(op, archivo, datos):
    with _CANDADO:
        m = manifiesto(op)
        m[archivo] = datos
        os.makedirs(os.path.join(op["salida"], "partes"), exist_ok=True)
        with open(os.path.join(op["salida"], "partes", "manifiesto.json"), "w", encoding="utf-8") as f:
            json.dump(m, f, ensure_ascii=False, indent=1, sort_keys=True)
        escribir_fuentes(op, m)


def escribir_fuentes(op, m):
    lineas = [
        "# Fuentes de `data/raw/gaia_dr4`", "",
        "Gaia DR4 (ESA/Gaia/DPAC, publicada el 2 de diciembre de 2026). Descarga con"
        " `python3 scripts/catalog/descargar_dr4.py <paso>` desde el Mac de Sergio. Datos crudos tal como los entrega"
        " el servicio TAP (acceso anónimo, `LANG=ADQL`, `FORMAT=csv`); solo se unen los lotes bajo una única cabecera."
        " Licencia: CC BY-SA 3.0 IGO. Los identificadores se suben con `TAP_UPLOAD` (tabla `ids`) salvo que la"
        " consulta lleve `IN (...)`.",
        "",
        "Servicios: `esa` = " + SERVICIOS["esa"] + "; `ari` = " + SERVICIOS["ari"] + "; `aip` = " + SERVICIOS["aip"]
        + ".",
        "",
        "| Archivo | Paso | Servicio | Descarga (hora local) | Identificadores pedidos | Filas | sha256 |",
        "| --- | --- | --- | --- | ---: | ---: | --- |",
    ]
    for archivo in sorted(m):
        d = m[archivo]
        lineas.append(f"| `{archivo}` | {d['paso']} | {', '.join(d['servicios'])} | {d['desde']} – {d['hasta']} |"
                      f" {d.get('ids', '—')} | {d['filas']} | `{d['sha256']}` |")
    lineas += ["", "## Consultas", ""]
    for archivo in sorted(m):
        lineas += [f"### `{archivo}`", "", "```sql", m[archivo]["consulta"], "```", ""]
    with open(os.path.join(op["salida"], "FUENTES.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lineas))


# ---------------------------------------------------------------- descarga por lotes, reanudable

def ahora():
    return datetime.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %z")


class Descarga:
    def __init__(self, op):
        self.op = op
        self.saturados = set()
        self.publicadas = {}
        self.candado = threading.Lock()

    def sirve(self, nombre, tap, consulta):
        """¿Tiene el servicio todas las columnas pedidas de las tablas que usa la consulta? (lee una vez por corrida)"""
        tablas = set(re.findall(re.escape(self.op["esquema"]) + r"\.(\w+)", consulta)) & set(COLUMNAS)
        with self.candado:
            if nombre not in self.publicadas:
                self.publicadas[nombre] = columnas_publicadas(tap, self.op)
        faltan = faltantes(self.publicadas[nombre], tablas)
        if faltan:
            print(f"  {nombre} no tiene {', '.join(faltan[:4])}{'…' if len(faltan) > 4 else ''}", flush=True)
        return not faltan

    def consulta(self, consulta, subida=None):
        """Prueba los servicios en orden. Devuelve (texto, nombre del servicio)."""
        ultimo = None
        for nombre, tap in servicios(self.op):
            if nombre in self.saturados:
                continue
            try:
                if not self.sirve(nombre, tap, consulta):
                    continue
                return ejecutar(tap, consulta, self.op, subida), nombre
            except Ocupado as err:
                print(f"  {nombre} saturado: {err}", flush=True)
                with self.candado:
                    self.saturados.add(nombre)
                ultimo = err
        raise Ocupado(str(ultimo) if ultimo else "ningún servicio disponible tiene las tablas de esta consulta")

    def lotes(self, paso, archivo, plantilla, ids=None, columna=("source_id", "long"), comprimir=False):
        """Baja `plantilla` (con TAP_UPLOAD.ids o con {ids}) por lotes, varios a la vez. Devuelve el texto unido."""
        op = self.op
        dir_partes = os.path.join(op["salida"], "partes", archivo.replace("/", "__"))
        os.makedirs(dir_partes, exist_ok=True)
        desde = ahora()
        tam = int(op["lote"]) if op["lote"] else (LOTE_SUBIDA if op["subida"] else LOTE_IN)
        grupos = [None] if ids is None else list(lotes(ids, tam))
        q = plantilla if isinstance(plantilla, str) else plantilla["subida" if op["subida"] else "in"]

        def uno(n, grupo):
            clave = hashlib.sha1((q + "\n" + ",".join(grupo or [])).encode()).hexdigest()[:12]
            ruta = os.path.join(dir_partes, f"{n:04d}_{clave}.csv")
            if os.path.exists(ruta):
                with open(ruta, encoding="utf-8") as f, open(ruta + ".servicio", encoding="utf-8") as g:
                    return f.read(), g.read().strip()
            if grupo is None:
                texto, nombre = self.consulta(plantilla)
            elif op["subida"]:
                texto, nombre = self.consulta(plantilla["subida"], (columna[0], columna[1], grupo))
            else:
                texto, nombre = self.consulta(plantilla["in"].format(ids=",".join(grupo)))
            with open(ruta + ".tmp", "w", encoding="utf-8") as f:
                f.write(texto)
            with open(ruta + ".servicio", "w", encoding="utf-8") as f:
                f.write(nombre)
            os.replace(ruta + ".tmp", ruta)
            print(f"  {archivo}: lote {n}/{len(grupos)} ({nombre})", flush=True)
            time.sleep(float(op["pausa"]))
            return texto, nombre

        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, int(op["paralelo"]))) as pool:
            futuros = [pool.submit(uno, n, g) for n, g in enumerate(grupos, 1)]
            resultados = [f.result() for f in futuros]  # el primer error se propaga; los lotes listos quedan guardados
        partes = [t for t, _ in resultados]
        usados = {s for _, s in resultados}
        texto, filas = unir_csv(partes) if partes else (",".join(cabecera_de(q)) + "\n", 0)
        destino = os.path.join(op["salida"], archivo)
        os.makedirs(os.path.dirname(destino), exist_ok=True)
        if comprimir:
            with gzip.GzipFile(destino, "wb", mtime=0) as f:
                f.write(texto.encode("utf-8"))
        else:
            with open(destino, "w", encoding="utf-8", newline="") as f:
                f.write(texto)
        registrar(op, archivo, {"paso": paso, "servicios": sorted(usados), "desde": desde, "hasta": ahora(),
                                "ids": len(ids) if ids is not None else "—", "filas": filas, "sha256": sha256(destino),
                                "consulta": q})
        print(f"  -> {destino}: {filas} filas", flush=True)
        return texto

    def a_la_vez(self, tareas):
        """Corre varias descargas independientes a la vez (cada una ya reparte sus lotes)."""
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, int(self.op["paralelo"]))) as pool:
            futuros = [pool.submit(t) for t in tareas]
            return [f.result() for f in futuros]


# ---------------------------------------------------------------- consultas

def cols(alias, tabla, excluir=()):
    return ", ".join(f"{alias}.{c}" for c in COLUMNAS[tabla] if c not in excluir)


def por_ids(e, tabla, alias, clave, columna_subida="source_id", extra="", select=None):
    """Plantillas para pedir `tabla` por una lista de identificadores (subida o IN)."""
    sel = select or cols(alias, tabla)
    return {
        "subida": f"SELECT {sel} FROM TAP_UPLOAD.ids AS u JOIN {e}.{tabla} AS {alias}"
                  f" ON {alias}.{clave} = u.{columna_subida}{extra}",
        "in": f"SELECT {sel} FROM {e}.{tabla} AS {alias}{extra} WHERE {alias}.{clave} IN ({{ids}})",
    }


def plantillas(e):
    gs = cols("g", "gaia_source", ("source_id",))
    con_gaia = " LEFT JOIN {e}.gaia_source AS g ON g.source_id = {a}.source_id"
    return {
        # Vecinos DR4 de cada source_id de DR3, con la astrometría DR4 (LEFT JOIN: el vecino puede no estar en
        # gaia_source, que en DR4 es solo el subconjunto de calidad alta).
        "vecinos": por_ids(e, "dr3_neighbourhood", "n", "dr3_source_id", extra=con_gaia.format(e=e, a="n"),
                           select=cols("n", "dr3_neighbourhood") + ", " + gs),
        "hip": por_ids(e, "hipparcos2_best_neighbour", "h", "original_ext_source_id", "hip",
                       extra=con_gaia.format(e=e, a="h"), select=cols("h", "hipparcos2_best_neighbour") + ", " + gs),
        "hip_completa": "SELECT " + cols("h", "hipparcos2_best_neighbour") + ", " + gs
                        + f" FROM {e}.hipparcos2_best_neighbour AS h" + con_gaia.format(e=e, a="h"),
        "brillantes": "SELECT " + cols("b", "bright_source_astrometry") + f" FROM {e}.bright_source_astrometry AS b",
        "capa": "SELECT " + ", ".join(COLUMNAS_CAPA) + f" FROM {e}.gaia_source AS c WHERE parallax_over_error >= 10"
                " AND ruwe < 1.4 AND phot_g_mean_mag IS NOT NULL AND phot_g_mean_mag >= {a} AND phot_g_mean_mag < {b}"
                " ORDER BY phot_g_mean_mag",
    }


# ---------------------------------------------------------------- pasos

def ids_de_listas():
    """(source_id de Gaia DR3, números HIP) de las dos listas de G-01, sin repetir."""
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


def ids_registro():
    """Gaia DR3 del registro HSB y de CNS5 (los mismos que gaia_dr3_registro.csv.gz)."""
    ids = set()
    with open(REGISTRO, newline="", encoding="utf-8") as f:
        ids.update(r["gaia_dr3"] for r in csv.DictReader(f) if r["gaia_dr3"])
    if os.path.exists(CNS5):
        with open(CNS5, newline="", encoding="utf-8") as f:
            ids.update(r["gaia_edr3_id"] for r in csv.DictReader(f) if r.get("gaia_edr3_id"))
    return sorted(ids, key=int)


def unir_pares(d, paso, prefijo, sufijo, a, b, n_ids):
    """Un par con las dos estrellas en la lista sale como primaria y como secundaria: se deja una vez."""
    lineas_a, lineas_b = a.splitlines(), b.splitlines()
    vistas, union = set(), [lineas_a[0]]
    for linea in lineas_a[1:] + lineas_b[1:]:
        if linea not in vistas:
            vistas.add(linea)
            union.append(linea)
    nombre = f"{prefijo}nss_resolved_pair{sufijo}.csv"
    destino = os.path.join(d.op["salida"], nombre)
    with open(destino, "w", encoding="utf-8", newline="") as f:
        f.write("\n".join(union) + "\n")
    registrar(d.op, nombre, {
        "paso": paso, "servicios": ["—"], "desde": "—", "hasta": ahora(), "ids": n_ids, "filas": len(union) - 1,
        "sha256": sha256(destino), "consulta": f"Unión sin filas repetidas de {prefijo}nss_resolved_pair{sufijo}_como_primaria.csv"
                                              f" y {prefijo}nss_resolved_pair{sufijo}_como_secundaria.csv"})


def binarias_y_masas(d, paso, prefijo, dr4):
    """Tablas de estrellas no simples de DR4 (principales y suplementarias) para una lista de source_id de DR4."""
    e = d.op["esquema"]
    tareas = []
    for sufijo in ("", "_supp"):
        tareas += [
            lambda s=sufijo: d.lotes(paso, f"{prefijo}nss_two_body_orbit{s}.csv",
                                     por_ids(e, "nss_two_body_orbit" + s, "t", "source_id"), dr4),
            lambda s=sufijo: d.lotes(paso, f"{prefijo}nss_resolved_pair{s}_como_primaria.csv",
                                     por_ids(e, "nss_resolved_pair" + s, "p", "source_id"), dr4),
            lambda s=sufijo: d.lotes(paso, f"{prefijo}nss_resolved_pair{s}_como_secundaria.csv",
                                     por_ids(e, "nss_resolved_pair" + s, "p", "source_id_secondary"), dr4),
            lambda s=sufijo: d.lotes(paso, f"{prefijo}nss_masses{s}.csv",
                                     por_ids(e, "nss_masses" + s, "m", "source_id"), dr4),
        ]
    r = d.a_la_vez(tareas)
    unir_pares(d, paso, prefijo, "", r[1], r[2], len(dr4))
    unir_pares(d, paso, prefijo, "_supp", r[5], r[6], len(dr4))


def dr4_de(texto):
    return {r["source_id"] for r in filas_csv(texto) if r["source_id"]}


def paso_descargar(d):
    dr3, _ = ids_de_listas()
    print(f"Listas G-01: {len(dr3)} Gaia DR3", flush=True)
    texto = d.lotes("descargar", "dr3_neighbourhood.csv", plantillas(d.op["esquema"])["vecinos"], dr3)
    dr4 = sorted(dr4_de(texto), key=int)
    print(f"source_id de DR4 encontrados: {len(dr4)}", flush=True)
    binarias_y_masas(d, "descargar", "", dr4)


def paso_brillantes(d):
    d.lotes("brillantes", "bright_source_astrometry.csv", plantillas(d.op["esquema"])["brillantes"])


def paso_registro(d):
    dr3 = ids_registro()
    print(f"Registro HSB y CNS5: {len(dr3)} Gaia DR3", flush=True)
    q = plantillas(d.op["esquema"])
    texto = d.lotes("registro", "registro/dr3_neighbourhood.csv.gz", q["vecinos"], dr3, comprimir=True)
    dr4 = sorted(dr4_de(texto), key=int)
    print(f"source_id de DR4 encontrados: {len(dr4)}", flush=True)
    binarias_y_masas(d, "registro", "registro/", dr4)


def paso_variables(d):
    """Periodos y clases de variabilidad de DR4 para las estrellas del registro que DR4 marca como variables."""
    ruta = os.path.join(d.op["salida"], "registro", "dr3_neighbourhood.csv.gz")
    if not os.path.exists(ruta):
        raise Uso(f"falta {ruta}: correr antes el paso registro")
    with gzip.open(ruta, "rt", encoding="utf-8") as f:
        filas = list(csv.DictReader(f))
    if filas and "phot_variable_flag" not in filas[0]:
        raise Uso(f"{ruta} no tiene phot_variable_flag: volver a correr el paso registro")
    ids = sorted({r["source_id"] for r in filas if r["source_id"]
                  and (r.get("phot_variable_flag") or "").strip().upper() == "VARIABLE"}, key=int)
    print(f"Estrellas del registro marcadas como variables en DR4: {len(ids)}", flush=True)
    e = d.op["esquema"]
    d.a_la_vez([(lambda t=t: d.lotes("variables", f"registro/{t}.csv", por_ids(e, t, "v", "source_id"), ids))
                for t in VARIABLES])


def paso_capa(d):
    plantilla = plantillas(d.op["esquema"])["capa"]
    tramos = list(zip(TRAMOS_CAPA, TRAMOS_CAPA[1:]))
    textos = d.a_la_vez([(lambda a=a, b=b: d.lotes("capa", f"capa/tramo_{a}_{b}.csv.gz", plantilla.format(a=a, b=b),
                                                    comprimir=True)) for a, b in tramos])
    texto, filas = unir_csv(textos)
    lineas = texto.splitlines()
    destino = os.path.join(d.op["salida"], "gaia_dr4_1m.csv.gz")
    with gzip.GzipFile(destino, "wb", mtime=0) as f:
        f.write(("\n".join(lineas[:FILAS_CAPA + 1]) + "\n").encode("utf-8"))
    m = manifiesto(d.op)
    registrar(d.op, "gaia_dr4_1m.csv.gz", {
        "paso": "capa", "servicios": sorted({s for k, v in m.items() if k.startswith("capa/") for s in v["servicios"]}),
        "desde": "—", "hasta": ahora(), "ids": "—", "filas": min(filas, FILAS_CAPA), "sha256": sha256(destino),
        "consulta": f"Tramos capa/tramo_*.csv.gz unidos en orden de G; primeras {FILAS_CAPA} filas (de {filas})"})
    print(f"  -> {destino}: {min(filas, FILAS_CAPA)} filas de {filas}", flush=True)


def paso_hip(d):
    """Enlace por Hipparcos de DR4: estrellas de las listas sin Gaia DR3, y la tabla completa."""
    _, hip = ids_de_listas()
    q = plantillas(d.op["esquema"])
    texto = d.lotes("hip", "hipparcos2_best_neighbour.csv", q["hip"], hip, ("hip", "int"))
    nuevos = dr4_de(texto)
    vecinos = os.path.join(d.op["salida"], "dr3_neighbourhood.csv")
    if os.path.exists(vecinos):
        with open(vecinos, encoding="utf-8") as f:
            ya = dr4_de(f.read())
        if nuevos - ya:  # órbitas y masas también para las fuentes halladas solo por HIP
            binarias_y_masas(d, "hip", "", sorted(ya | nuevos, key=int))
    d.lotes("hip", "hipparcos2_best_neighbour_completa.csv.gz", q["hip_completa"], comprimir=True)


PASOS = {"descargar": paso_descargar, "brillantes": paso_brillantes, "registro": paso_registro,
         "variables": paso_variables, "capa": paso_capa, "hip": paso_hip}


def main(argv):
    op, resto = opciones(argv)
    if resto == ["comprobar"]:
        return comprobar(op)
    if resto and all(p in PASOS or p == "todo" for p in resto):
        os.makedirs(op["salida"], exist_ok=True)
        d = Descarga(op)
        nombres = list(PASOS) if "todo" in resto else resto
        for nombre in nombres:
            print(f"== {nombre} ({ahora()})", flush=True)
            PASOS[nombre](d)
        print(f"== listo ({ahora()})", flush=True)
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Ocupado as err:
        print("SATURADO:", err)
        sys.exit(3)
    except Rechazada as err:
        print("RECHAZADA:", err)
        sys.exit(4)
    except Uso as err:
        print("USO:", err)
        sys.exit(2)
