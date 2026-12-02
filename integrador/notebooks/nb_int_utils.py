# CELL
# nb_int_utils - funciones compartidas del pipeline integrador.
# Se incluye con %run "/nb_int_utils" desde las notebooks del integrador.
import json
import re
import uuid
import unicodedata
from collections import Counter
from datetime import datetime, date, timedelta
from zoneinfo import ZoneInfo

import notebookutils
from delta.tables import DeltaTable
from pyspark.sql import DataFrame
from pyspark.sql import functions as F
from pyspark.sql.types import (StructType, StructField, StringType, TimestampType,
                               LongType, DateType, BooleanType, DoubleType, DecimalType)

# Las fechas se guardan como hora local de Argentina sin zona (D03).
# Con la sesion en UTC, Spark no desplaza los valores al escribirlos.
spark.conf.set("spark.sql.session.timeZone", "UTC")
# Fechas: parser estricto (un mes 23 es invalido, no se "corre" al año siguiente como en el modo LEGACY).
spark.conf.set("spark.sql.legacy.timeParserPolicy", "CORRECTED")
# Fechas anteriores a 1900 (por ejemplo la "fecha cero" 1899-12-30 de algunos ERP): se escriben y leen tal cual,
# en calendario gregoriano. Con el modo por defecto (EXCEPTION) Spark aborta la escritura de Bronze.
for _k in ("int96RebaseModeInWrite", "int96RebaseModeInRead", "datetimeRebaseModeInWrite", "datetimeRebaseModeInRead"):
    spark.conf.set(f"spark.sql.parquet.{_k}", "CORRECTED")

# CELL
# ---------- Configuracion por ambiente (D13) ----------
_vl = notebookutils.variableLibrary.getLibrary("vl_int_config")
ENVIRONMENT = _vl.ambiente
TIME_ZONE = _vl.zona_horaria
SCHEMA_STAGING = _vl.schema_staging

WORKSPACE_ID = notebookutils.runtime.context["currentWorkspaceId"]


def _lakehouse_id(name):
    return notebookutils.lakehouse.get(name)["id"]


LH_CONTROL_ID = _lakehouse_id(_vl.lh_control)
LH_BRONZE_ID = _lakehouse_id(_vl.lh_bronze)
LH_SILVER_ID = _lakehouse_id(_vl.lh_silver)


def table_path(lakehouse_id, schema, table):
    return f"abfss://{WORKSPACE_ID}@onelake.dfs.fabric.microsoft.com/{lakehouse_id}/Tables/{schema}/{table}"


LOG_PATH = table_path(LH_CONTROL_ID, "dbo", "t_int_log_eventos")
STATE_PATH = table_path(LH_CONTROL_ID, "dbo", "t_int_estado_tabla")

# La configuración la administra la app del integrador (SQL Database replicada en OneLake).
# Se lee por shortcuts en lh_int_control, filtrando por el ambiente de este workspace.
APP_TABLES_PATH = table_path(LH_CONTROL_ID, "dbo", "app_tabla_ingesta")
APP_CONNECTIONS_PATH = table_path(LH_CONTROL_ID, "dbo", "app_conexion")
APP_SCHEDULES_PATH = table_path(LH_CONTROL_ID, "dbo", "app_horario")
APP_PROD_ENABLEMENT_PATH = table_path(LH_CONTROL_ID, "dbo", "app_habilitacion_prod")
APP_DB_SOURCE_PATH = table_path(LH_CONTROL_ID, "dbo", "app_origen_base_datos")
APP_FILE_SOURCE_PATH = table_path(LH_CONTROL_ID, "dbo", "app_origen_archivo")

print(f"Ambiente={ENVIRONMENT} | workspace={WORKSPACE_ID} | control={LH_CONTROL_ID} | bronze={LH_BRONZE_ID} | silver={LH_SILVER_ID}")

# CELL
# ---------- Fechas (D03: UTC-3, hora de Argentina) ----------
def now_ar():
    """Fecha y hora actual de Argentina, sin zona horaria."""
    return datetime.now(ZoneInfo(TIME_ZONE)).replace(tzinfo=None)


def parse_datetime(value):
    if value is None or (isinstance(value, str) and value.strip() == ""):
        return None
    if isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value).replace("Z", "")[:26])


def parse_process_date(value):
    return date.fromisoformat(str(value)[:10])

# CELL
# ---------- Nomenclatura (seccion 7 del contrato) ----------
_RE_CODE_X = re.compile(r'([A-Z]\d+)x([A-Z])')  # H21xDia -> H21_x_Dia
_RE_WORD = re.compile(r'(.)([A-Z][a-z]+)')
_RE_LOWER_UPPER = re.compile(r'([a-z0-9])([A-Z])')
_RE_INVALID = re.compile(r'[^0-9a-zA-Z_]+')
_RE_UNDERSCORES = re.compile(r'_+')

# Casos que la regla no resuelve por ambiguedad semantica: {"NombreOriginal": "nombre_forzado"}
NAME_OVERRIDES = {}


def _strip_accents(s):
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))


def camel_to_snake(name):
    s = _strip_accents(str(name)).strip().replace(" ", "_")
    s = _RE_CODE_X.sub(r'\1_x_\2', s)
    s = _RE_WORD.sub(r'\1_\2', s)
    s = _RE_LOWER_UPPER.sub(r'\1_\2', s)
    s = _RE_INVALID.sub('_', s)
    s = _RE_UNDERSCORES.sub('_', s)
    s = s.strip('_').lower()
    if not s:
        raise ValueError(f"El nombre '{name}' queda vacio al convertirlo a snake_case. Agregar un override en NAME_OVERRIDES.")
    return s


def to_snake_case(name):
    return NAME_OVERRIDES.get(name, camel_to_snake(name))


def columns_to_snake_case(df):
    new_names = [to_snake_case(c) for c in df.columns]
    duplicates = {n for n, k in Counter(new_names).items() if k > 1}
    if duplicates:
        detail = {n: [o for o, m in zip(df.columns, new_names) if m == n] for n in duplicates}
        raise ValueError(f"Colision de nombres al convertir a snake_case: {detail}. Agregar un override en NAME_OVERRIDES.")
    return df.toDF(*new_names)


# ---------- Aplanado de JSON (archivos JSON; se aplica al pasar a Silver) ----------
_JSON_PATH_RE = re.compile(r"^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$")
# Precision fija para los numeros con decimales parseados por Spark: la inferencia varia segun los valores de cada
# lote. Escala 18 para no redondear (tolerancia 0); el tipado de Silver ajusta despues.
DECIMAL_JSON = "decimal(38,18)"


def json_unnest_paths(cfg):
    return [r.strip() for r in (cfg.get("coleccion_json") or "").split(",") if r.strip()]


def _parse_json_column(df, col):
    """Convierte una columna de texto JSON en su estructura, infiriendo el esquema de todos sus valores."""
    from pyspark.sql.types import StringType
    if not isinstance(df.schema[col].dataType, StringType):
        return df
    texts = (df.where(F.col(f"`{col}`").isNotNull())
             .select(F.concat(F.lit('{"v":'), F.col(f"`{col}`"), F.lit("}")).alias("t")).rdd.map(lambda r: r[0]))
    json_schema = spark.read.option("prefersDecimal", "true").json(texts).schema
    if "v" not in json_schema.fieldNames():
        return df
    return df.withColumn(col, F.from_json(F.col(f"`{col}`"), json_schema["v"].dataType))


def _expand_struct(df, col):
    """Reemplaza una columna struct por sus campos. Si un campo choca con una columna existente, se prefija."""
    existing = {c.lower() for c in df.columns if c != col}
    fields = []
    for f in df.schema[col].dataType.fieldNames():
        name = f if f.lower() not in existing else f"{col}_{f}"
        if name.lower() in existing:
            raise ValueError(f"Aplanado JSON: el campo {col}.{f} choca con la columna {name}")
        existing.add(name.lower())
        fields.append(F.col(f"`{col}`.`{f}`").alias(name))
    return df.select(*[F.col(f"`{c}`") for c in df.columns if c != col], *fields)


def _fix_decimals(kind):
    from pyspark.sql.types import ArrayType, DecimalType, StructField, StructType
    if isinstance(kind, DecimalType):
        return DecimalType(38, 18)
    if isinstance(kind, ArrayType):
        return ArrayType(_fix_decimals(kind.elementType), kind.containsNull)
    if isinstance(kind, StructType):
        return StructType([StructField(f.name, _fix_decimals(f.dataType), f.nullable) for f in kind.fields])
    return kind


def flatten_json(df, paths):
    """Deja un JSON en forma de tabla. `paths` son los arreglos que se desanidan, en orden ('rows', 'rows.Detalle').
    - Si el Copy ya los desanido (columnas 'rows.Detalle.Cantidad'), descarta las filas de arreglos vacios.
    - Si quedaron como texto JSON, los parsea y desanida en Spark.
    - Expande los objetos y simplifica los nombres al ultimo segmento ('Cantidad'); si chocan, se prefija el padre.
    - Los numeros con decimales que parsea Spark pasan a decimal(38,18) (sin redondeo).
    Un arreglo vacio no genera filas (como explode): se informa cuantas filas se descartaron.
    Devuelve (df, info)."""
    from pyspark.sql.types import StructType
    info = {"rutas": paths}
    # 1) Arreglos desanidados por el Copy: un arreglo vacio deja todas sus columnas en nulo.
    empty_rows = 0
    for path in paths:
        cols = [c for c in df.columns if c.startswith(path + ".")]
        if cols:
            empty_cond = " AND ".join(f"`{c}` IS NULL" for c in cols)
            n = df.where(empty_cond).count()
            if n:
                empty_rows += n
                df = df.where(f"NOT ({empty_cond})")
    copy_unnested = {r for r in paths if any(c.startswith(r + ".") for c in df.columns)}
    # 2) Nombres con ruta -> ultimo segmento; si se repite, se agregan segmentos del padre.
    final_names = {}
    for c in df.columns:
        parts = c.split(".")
        for k in range(1, len(parts) + 1):
            name = "_".join(parts[-k:])
            others = [o for o in df.columns if o != c and "_".join(o.split(".")[-k:]).lower() == name.lower()]
            if not others:
                break
        final_names[c] = name
    if any(c != n for c, n in final_names.items()):
        df = df.select(*[F.col(f"`{c}`").alias(n) for c, n in final_names.items()])
    # 3) Arreglos que quedaron como texto JSON: se parsean y desanidan aca.
    for path in paths:
        if path in copy_unnested:
            continue
        col = path.split(".")[-1]
        current = next((c for c in df.columns if c.lower() == col.lower()), None)
        if current is None:
            raise ValueError(f"Aplanado JSON: no existe el arreglo '{path}'. Columnas: {df.columns}")
        df = _parse_json_column(df, current)
        empty_rows += df.where(F.coalesce(F.size(F.col(f"`{current}`")), F.lit(0)) <= 0).count()
        df = df.withColumn(current, F.explode(F.col(f"`{current}`")))
        while any(isinstance(f.dataType, StructType) for f in df.schema.fields):
            s = next(f.name for f in df.schema.fields if isinstance(f.dataType, StructType))
            df = _expand_struct(df, s)
    # 4) Decimales de Spark con precision fija (la inferencia de JSON da precisiones variables por lote).
    for f in df.schema.fields:
        new_type = _fix_decimals(f.dataType)
        if new_type != f.dataType:
            df = df.withColumn(f.name, F.col(f"`{f.name}`").cast(new_type))
    info["filas_sin_elementos"] = empty_rows
    return df, info


# ---------- Tipado de Silver ----------
# Primera carga: se infiere el tipo de las columnas de texto y de las float y Silver se crea tipada.
# Cargas siguientes: el lote se convierte a los tipos de Silver; si un valor no entra, la carga falla.
# El formato de las fechas que llegan como texto queda en los metadatos de la columna en Delta.
DATE_FORMATS = [
    "yyyy-MM-dd HH:mm:ss[.SSSSSSSSS]",
    "yyyy-MM-dd'T'HH:mm:ss[.SSSSSSSSS]",
    "yyyy-MM-dd",
    "dd/MM/yyyy HH:mm:ss",
    "MM/dd/yyyy HH:mm:ss",
    "dd/MM/yyyy",
    "MM/dd/yyyy",
    "yyyy/MM/dd HH:mm:ss",
    "yyyy/MM/dd",
]
_DATE_ONLY_FORMATS = {"yyyy-MM-dd", "dd/MM/yyyy", "MM/dd/yyyy", "yyyy/MM/dd"}
_AMBIGUOUS_FORMATS = [("dd/MM/yyyy HH:mm:ss", "MM/dd/yyyy HH:mm:ss"), ("dd/MM/yyyy", "MM/dd/yyyy")]
FORMAT_METADATA_KEY = "formato_origen"
MIN_RELIABLE_VALUES = 50


def _to_date(col, formats, date_only):
    vals = [F.try_to_timestamp(F.trim(F.col(f"`{col}`")), F.lit(f)) for f in formats]
    ts = F.coalesce(*vals) if len(vals) > 1 else vals[0]
    return ts.cast("date") if date_only else ts


def _decimal_type(int_digits, scale):
    scale = max(int(scale or 0), 4)
    precision = 18 if (int_digits or 0) + scale <= 14 else 38
    return f"decimal({precision},{min(scale, precision - 1)})"


def infer_types(df, keys, text_to_number=False):
    """Primera carga: tipo mas estricto que cumplen el 100% de los valores no nulos.
    - Texto con fechas -> date/timestamp (todos los origenes).
    - float -> decimal (todos los origenes).
    - Texto con numeros o true/false -> int/bigint/decimal/boolean solo si text_to_number (CSV, que no trae tipos);
      en bases de datos y JSON el origen ya distingue texto de numero, y un numero como texto suele ser un codigo.
    No toca las claves ni las columnas que ya tienen otro tipo. Devuelve (df convertido, types, to_review)."""
    from pyspark.sql.types import StringType, DoubleType, FloatType
    keys_lower = {c.lower() for c in keys}
    texts = [f.name for f in df.schema.fields if isinstance(f.dataType, StringType)
             and f.name.lower() not in keys_lower and not f.name.startswith("_")]
    floats = [f.name for f in df.schema.fields if isinstance(f.dataType, (DoubleType, FloatType))
              and f.name.lower() not in keys_lower]
    if not texts and not floats:
        return df, {}, []
    aggs = []
    for c in texts:
        v = F.trim(F.col(f"`{c}`"))
        nn = F.col(f"`{c}`").isNotNull()
        aggs += [F.count(F.col(f"`{c}`")).alias(f"{c}|n"),
                 F.sum(F.when(nn & v.rlike(r"^-?(0|[1-9][0-9]{0,17})$"), 1).otherwise(0)).alias(f"{c}|ent"),
                 F.sum(F.when(nn & v.rlike(r"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$"), 1).otherwise(0)).alias(f"{c}|dec"),
                 F.max(F.length(F.regexp_extract(v, r"^-?([0-9]+)", 1))).alias(f"{c}|dige"),
                 F.max(F.length(F.regexp_extract(v, r"\.([0-9]+)$", 1))).alias(f"{c}|esc"),
                 F.sum(F.when(nn & F.lower(v).isin("true", "false"), 1).otherwise(0)).alias(f"{c}|bool")]
        for i, fmt in enumerate(DATE_FORMATS):
            aggs.append(F.sum(F.when(F.try_to_timestamp(F.trim(F.col(f"`{c}`")), F.lit(fmt)).isNotNull(), 1).otherwise(0))
                        .alias(f"{c}|f{i}"))
        for i, (a, b) in enumerate(_AMBIGUOUS_FORMATS):
            pa = F.try_to_timestamp(F.trim(F.col(f"`{c}`")), F.lit(a)).isNotNull()
            pb = F.try_to_timestamp(F.trim(F.col(f"`{c}`")), F.lit(b)).isNotNull()
            aggs += [F.sum(F.when(pa & ~pb, 1).otherwise(0)).alias(f"{c}|solo_a{i}"),
                     F.sum(F.when(pb & ~pa, 1).otherwise(0)).alias(f"{c}|solo_b{i}")]
    for c in floats:
        x = F.col(f"`{c}`")
        exact = F.regexp_replace(x.cast("decimal(38,18)").cast("string"), r"\.?0+$", "")
        aggs += [F.count(x).alias(f"{c}|n"),
                 F.max(F.length(F.floor(F.abs(x)).cast("decimal(38,0)").cast("string"))).alias(f"{c}|dige"),
                 F.max(F.length(F.regexp_extract(exact, r"\.([0-9]+)$", 1))).alias(f"{c}|esc"),
                 F.sum(F.when(x.isNotNull() & x.cast("decimal(38,18)").isNull(), 1).otherwise(0)).alias(f"{c}|fuera")]
    r = df.agg(*aggs).collect()[0].asDict()

    types, to_review, columns = {}, [], {}
    for c in texts:
        n = r[f"{c}|n"]
        if n == 0:
            to_review.append({"columna": c, "tipo": "string", "motivo": "sin valores en la primera carga"})
            continue
        if text_to_number and r[f"{c}|bool"] == n:
            types[c] = {"tipo": "boolean"}
            columns[c] = (F.lower(F.trim(F.col(f"`{c}`"))) == "true").alias(c)
        elif text_to_number and r[f"{c}|ent"] == n:
            kind = "int" if (r[f"{c}|dige"] or 0) <= 9 else "bigint"
            types[c] = {"tipo": kind}
            columns[c] = F.trim(F.col(f"`{c}`")).cast(kind).alias(c)
        elif text_to_number and r[f"{c}|dec"] == n:
            kind = _decimal_type(r[f"{c}|dige"], r[f"{c}|esc"])
            types[c] = {"tipo": kind}
            columns[c] = F.trim(F.col(f"`{c}`")).cast(kind).alias(c)
        else:
            # Fechas: formatos que parsean algun valor; dd/MM y MM/dd se desambiguan con valores > 12.
            candidates = [fmt for i, fmt in enumerate(DATE_FORMATS) if r[f"{c}|f{i}"] > 0]
            reason = None
            for i, (a, b) in enumerate(_AMBIGUOUS_FORMATS):
                if a in candidates and b in candidates:
                    sa, sb = r[f"{c}|solo_a{i}"], r[f"{c}|solo_b{i}"]
                    if sa and sb:
                        candidates = []  # mezcla dia/mes en ambos ordenes: no es una fecha confiable
                        reason = f"mezcla fechas dd/MM y MM/dd ({sa} y {sb} valores)"
                    elif sb:
                        candidates.remove(a)
                    else:
                        candidates.remove(b)
                        if not sa:
                            reason = "fecha ambigua: no hay dias > 12; se asumio dd/MM"
            if candidates:
                date_only = all(f in _DATE_ONLY_FORMATS for f in candidates)
                conv = _to_date(c, candidates, date_only)
                covered = df.where(F.col(f"`{c}`").isNotNull() & conv.isNotNull()).count()
                if covered == n:
                    kind = "date" if date_only else "timestamp"
                    types[c] = {"tipo": kind, "formatos": candidates}
                    columns[c] = conv.alias(c, metadata={FORMAT_METADATA_KEY: "|".join(candidates)})
                    if reason:
                        to_review.append({"columna": c, "tipo": kind, "motivo": reason})
                    continue
            if reason:
                to_review.append({"columna": c, "tipo": "string", "motivo": reason})
            continue
        if n < MIN_RELIABLE_VALUES:
            to_review.append({"columna": c, "tipo": types[c]["tipo"], "motivo": f"solo {n} valores en la primera carga"})
    for c in floats:
        x = F.col(f"`{c}`")
        if r[f"{c}|fuera"]:
            to_review.append({"columna": c, "tipo": "double", "motivo": "valores fuera del rango de decimal(38,18); se deja double"})
            continue
        kind = _decimal_type(r[f"{c}|dige"], r[f"{c}|esc"])
        # Verificacion: la conversion tiene que ser exacta (tolerancia 0); si no, se amplia la escala.
        lossy = df.where(x.isNotNull() & (x.cast(kind).cast("double") != x)).count()
        if lossy:
            kind = "decimal(38,18)"
        types[c] = {"tipo": kind}
        columns[c] = x.cast(kind).alias(c)
        if lossy or (r[f"{c}|esc"] or 0) > 8:
            to_review.append({"columna": c, "tipo": kind,
                              "motivo": f"float con {r[f'{c}|esc']} decimales (probable redondeo de calculo); revisar la escala"})
    if columns:
        df = df.select(*[columns.get(c, F.col(f"`{c}`")) for c in df.columns])
    return df, types, to_review


def convert_to_silver(df, silver_schema):
    """Cargas siguientes: convierte el lote a los tipos de Silver. Falla si un valor no nulo no se puede convertir
    o cambiaria (ceros a la izquierda, decimales que no entran). Tolerancia 0."""
    from pyspark.sql.types import StringType, DateType, TimestampType, DoubleType, FloatType, NumericType
    target = {f.name: f for f in silver_schema.fields}
    cols, checks = [], []
    for f in df.schema.fields:
        d = target.get(f.name)
        if d is None or d.dataType == f.dataType:
            cols.append(F.col(f"`{f.name}`"))
            continue
        src = F.col(f"`{f.name}`")
        if isinstance(f.dataType, StringType) and isinstance(d.dataType, (DateType, TimestampType)):
            formats = (d.metadata.get(FORMAT_METADATA_KEY) or "").split("|") if d.metadata.get(FORMAT_METADATA_KEY) else DATE_FORMATS
            conv = _to_date(f.name, formats, isinstance(d.dataType, DateType))
            invalid = src.isNotNull() & conv.isNull()
        else:
            conv = (F.trim(src) if isinstance(f.dataType, StringType) else src).cast(d.dataType)
            invalid = src.isNotNull() & conv.isNull()
            if isinstance(f.dataType, StringType) and isinstance(d.dataType, NumericType):
                invalid = invalid | (src.isNotNull() & F.trim(src).rlike(r"^-?0[0-9]"))
            if isinstance(f.dataType, (DoubleType, FloatType)):
                invalid = invalid | (src.isNotNull() & (conv.cast("double") != src))
        cols.append(conv.alias(f.name, metadata=d.metadata))
        checks.append((f.name, f.dataType.simpleString(), d.dataType.simpleString(), invalid))
    if not checks:
        return df
    invalid_counts = df.agg(*[F.sum(F.when(inv, 1).otherwise(0)).alias(n) for n, _, _, inv in checks]).collect()[0].asDict()
    errors = []
    for n, src_type, dest, inv in checks:
        if invalid_counts[n]:
            examples = [r[0] for r in df.where(inv).select(F.col(f"`{n}`").cast("string")).distinct().limit(5).collect()]
            errors.append(f"{n} ({src_type} -> {dest}): {invalid_counts[n]} valores invalidos, ejemplos {examples}")
    if errors:
        raise ValueError("Tipo de dato: el lote trae valores que no entran en el tipo de Silver. " + "; ".join(errors))
    return df.select(*cols)


def staging_table_name(cfg):
    return to_snake_case(f"{cfg['origen']}_{cfg['nombre']}")


def bronze_table_name(cfg):
    return to_snake_case(cfg["nombre"])


def silver_table_name(cfg):
    # Silver es espejo 1 a 1 del origen: mismo nombre que en Bronze, salvo que se indique otro.
    if (cfg.get("nombre_destino") or "").strip():
        return to_snake_case(cfg["nombre_destino"].strip())
    return to_snake_case(cfg["nombre"])


def process_name(cfg):
    return f"{cfg['origen']}_{cfg['nombre']}"


def source_system(cfg):
    if is_database_source(cfg):
        return f"{cfg['tipo_origen']}_{cfg['base']}"
    if is_file_source(cfg):
        return f"{cfg['tipo_origen']}_{cfg['contenedor']}"
    return cfg["tipo_origen"]


def source_table(cfg):
    if is_database_source(cfg):
        return f"{cfg['esquema']}.{cfg['tabla']}"
    if is_file_source(cfg):
        folder = (cfg.get("carpeta") or "").strip("/")
        pattern = cfg.get("patron_archivo") or "*"
        return f"{folder}/{pattern}" if folder else pattern
    return cfg["nombre"]


def target_schema(cfg):
    # Esquema de Bronze y Silver: abreviatura del origen (registro de origenes de la app).
    return to_snake_case(cfg["origen"])

# CELL
# ---------- Contrato de metadata (seccion 2) ----------
SOURCE_TYPES = {"SQLSERVER", "SAPHANA", "SAPBW", "POSTGRESQL", "ADLS", "AZBLOB", "S3", "SHAREPOINT", "REST"}
# POSTGRESQL, ADLS y S3 estan armados pero sin probar contra un origen real.
IMPLEMENTED_SOURCE_TYPES = {"SQLSERVER", "POSTGRESQL", "ADLS", "AZBLOB", "S3", "SHAREPOINT"}
LOAD_TYPES = {"merge", "full"}
# Familia de extension de metadata por tipo de origen (multiorigen.md, seccion 3)
EXTENSION_BY_SOURCE_TYPE = {"SQLSERVER": "base_datos", "POSTGRESQL": "base_datos", "SAPHANA": "base_datos",
                            "SAPBW": "base_datos", "ADLS": "archivo", "AZBLOB": "archivo", "S3": "archivo",
                            "SHAREPOINT": "archivo", "REST": "rest"}
# Origenes leidos con notebook (Microsoft Graph): su conexion guarda los nombres de los secretos en Key Vault.
KEY_VAULT_SOURCE_TYPES = {"SHAREPOINT"}
COMPUTE_PROFILES = {"small", "medium", "large"}
INCREMENTAL_TYPES = {"fecha", "numero"}
FILE_FORMATS = {"JSON", "CSV", "PARQUET", "EXCEL"}
# Formatos por tipo: EXCEL solo lo lee la notebook de SharePoint; los Copy de Storage y S3, el resto.
FILE_FORMATS_BY_SOURCE_TYPE = {"SHAREPOINT": {"CSV", "EXCEL"}}
# Incremental de archivos: por fecha de modificacion del archivo, no por una columna del dato.
FILE_MODIFIED_COLUMN = "$modificacion_archivo"


def is_database_source(cfg):
    return EXTENSION_BY_SOURCE_TYPE.get(cfg.get("tipo_origen")) == "base_datos"


def is_file_source(cfg):
    return EXTENSION_BY_SOURCE_TYPE.get(cfg.get("tipo_origen")) == "archivo"


def is_file_incremental(cfg):
    return is_file_source(cfg) and (cfg.get("columna_incremental") or "") == FILE_MODIFIED_COLUMN


_SQL_STRING_RE = re.compile(r"'(?:[^']|'')*'")
_FORBIDDEN_FILTER_WORDS_RE = re.compile(
    r"\b(insert|update|delete|merge|drop|alter|create|truncate|exec|execute|grant|revoke|deny|into|union|"
    r"shutdown|backup|restore|dbcc|waitfor|openrowset|openquery|opendatasource|bulk|copy|call|declare|"
    r"xp_\w+)\b", re.I)
MAX_FILTER_LENGTH = 2000


def source_filter_problem(text):
    """Motivo por el que filtro_origen no es aceptable, o None. El filtro se concatena en el WHERE de la consulta
    al origen: debe ser una condicion de solo lectura (contratos_integrador.md, OrigenBaseDatos). Misma regla en la app."""
    f = (text or "").strip()
    if not f:
        return None
    if len(f) > MAX_FILTER_LENGTH:
        return f"supera los {MAX_FILTER_LENGTH} caracteres"
    if f.count("'") % 2:
        return "tiene una comilla sin cerrar"
    code = _SQL_STRING_RE.sub("''", f)
    for token in (";", "--", "/*", "*/"):
        if token in code:
            return f"no puede contener '{token}'"
    depth = 0
    for ch in code:
        depth += 1 if ch == "(" else -1 if ch == ")" else 0
        if depth < 0:
            break
    if depth != 0:
        return "tiene parentesis sin cerrar o de mas"
    m = _FORBIDDEN_FILTER_WORDS_RE.search(code)
    if m:
        return f"no puede usar '{m.group(1).upper()}' (solo condiciones de lectura)"
    return None


DEFAULT_VOLUME_DROP_PCT = 50


def volume_drop_threshold(cfg):
    """% minimo de filas (respecto de Silver) que debe traer una carga full para reemplazar Silver. 0 = sin control.
    Sin valor en la tabla, DEFAULT_VOLUME_DROP_PCT."""
    value = cfg.get("umbral_caida_volumen")
    return DEFAULT_VOLUME_DROP_PCT if value is None else int(value)


def validate_table_config(cfg, connections):
    """Devuelve la lista de errores de una fila de metadata. Lista vacia = valida."""
    errors = []
    for field in ("id_tabla", "nombre", "proyecto", "origen", "tipo_origen", "conector", "tipo_carga", "perfil_computo"):
        if not cfg.get(field):
            errors.append(f"'{field}' es obligatorio")
    if cfg.get("origen") and not re.fullmatch(r"[a-z][a-z0-9_]*", cfg["origen"]):
        errors.append(f"origen '{cfg['origen']}' no es una abreviatura valida (snake_case)")
    if is_database_source(cfg):
        for field in ("base", "esquema", "tabla"):
            if not cfg.get(field):
                errors.append(f"'{field}' es obligatorio para origenes de base de datos (falta la extension OrigenBaseDatos)")
        problem = source_filter_problem(cfg.get("filtro_origen"))
        if problem:
            errors.append(f"filtro_origen {problem}")
    if is_file_source(cfg):
        if not cfg.get("contenedor"):
            errors.append("'contenedor' es obligatorio para origenes de archivos (falta la extension OrigenArchivo)")
        allowed = FILE_FORMATS_BY_SOURCE_TYPE.get(cfg.get("tipo_origen"), FILE_FORMATS - {"EXCEL"})
        if cfg.get("formato") not in allowed:
            errors.append(f"formato '{cfg.get('formato')}' no es valido para {cfg.get('tipo_origen')} {sorted(allowed)}")
        if cfg.get("tipo_origen") == "SHAREPOINT" and cfg.get("contenedor") \
                and not re.fullmatch(r"sites/[^/]+", cfg["contenedor"].strip(), re.I):
            errors.append("en SharePoint el contenedor es el sitio: sites/<nombre>")
        if cfg.get("formato") == "CSV" and not cfg.get("delimitador"):
            errors.append("'delimitador' es obligatorio para archivos CSV")
        invalid_paths = [r for r in json_unnest_paths(cfg) if not _JSON_PATH_RE.match(r)]
        if invalid_paths:
            errors.append(f"coleccion_json: rutas invalidas {invalid_paths} (ejemplo: 'rows, rows.Detalle')")
        col = (cfg.get("columna_incremental") or "").strip()
        if col and col != FILE_MODIFIED_COLUMN:
            errors.append(f"en archivos el incremental es por archivos nuevos (columna_incremental '{FILE_MODIFIED_COLUMN}')")
        if col and cfg.get("tipo_incremental") != "fecha":
            errors.append("el incremental por archivos nuevos requiere tipo_incremental 'fecha'")
    elif (cfg.get("columna_incremental") or "") == FILE_MODIFIED_COLUMN:
        errors.append(f"'{FILE_MODIFIED_COLUMN}' solo aplica a origenes de archivos")
    if cfg.get("perfil_computo") and cfg["perfil_computo"] not in COMPUTE_PROFILES:
        errors.append(f"perfil_computo '{cfg['perfil_computo']}' no es valido {sorted(COMPUTE_PROFILES)}")
    umbral = cfg.get("umbral_caida_volumen")
    if umbral is not None and not (0 <= int(umbral) <= 100):
        errors.append("umbral_caida_volumen debe estar entre 0 y 100")
    if (cfg.get("columna_incremental") or "").strip():
        if cfg.get("tipo_incremental") not in INCREMENTAL_TYPES:
            errors.append("tipo_incremental debe ser 'fecha' o 'numero' si hay columna_incremental")
        if cfg.get("tipo_carga") != "merge":
            errors.append("la carga incremental requiere tipo_carga 'merge'")
        if cfg.get("solape") is not None and int(cfg["solape"]) < 0:
            errors.append("solape debe ser mayor o igual a 0")
    if cfg.get("tipo_origen") not in SOURCE_TYPES:
        errors.append(f"tipo_origen '{cfg.get('tipo_origen')}' no es valido {sorted(SOURCE_TYPES)}")
    elif cfg.get("tipo_origen") not in IMPLEMENTED_SOURCE_TYPES:
        errors.append(f"tipo_origen '{cfg.get('tipo_origen')}' todavia no esta implementado en el integrador")
    if cfg.get("tipo_carga") not in LOAD_TYPES:
        errors.append(f"tipo_carga '{cfg.get('tipo_carga')}' no es valido {sorted(LOAD_TYPES)}")
    if cfg.get("tipo_carga") == "merge" and not (cfg.get("campos_claves") or "").strip():
        errors.append("campos_claves es obligatorio para tipo_carga 'merge'")
    if (cfg.get("columna_desempate") or "").strip() and cfg.get("tipo_carga") != "merge":
        errors.append("columna_desempate solo aplica a tipo_carga 'merge'")
    if cfg.get("usar_nolock") and cfg.get("tipo_origen") != "SQLSERVER":
        errors.append("usar_nolock solo aplica a tipo_origen SQLSERVER")
    conn = connections.get(cfg.get("conector"))
    if conn is None:
        errors.append(f"El conector '{cfg.get('conector')}' no existe o no está activo en {ENVIRONMENT}")
    elif conn.get("tipo_origen") != cfg.get("tipo_origen"):
        errors.append(f"El conector '{cfg.get('conector')}' es de tipo {conn.get('tipo_origen')} y la tabla es {cfg.get('tipo_origen')}")
    return errors

# CELL
# ---------- Contrato de log (seccion 3) ----------
SCHEMA_LOG = StructType([
    StructField("id_evento", StringType(), False),
    StructField("id_ejecucion", StringType(), False),
    StructField("id_tabla", StringType()),
    StructField("run_id", StringType()),
    StructField("run_id_padre", StringType()),
    StructField("proceso", StringType()),
    StructField("capa", StringType()),
    StructField("tipo_evento", StringType()),
    StructField("estado", StringType()),
    StructField("trigger_type", StringType()),
    StructField("ambiente", StringType()),
    StructField("sistema_origen", StringType()),
    StructField("tabla_origen", StringType()),
    StructField("tabla_destino", StringType()),
    StructField("fecha_proceso", DateType()),
    StructField("fecha_inicio", TimestampType()),
    StructField("fecha_fin", TimestampType()),
    StructField("registros_leidos", LongType()),
    StructField("registros_insertados", LongType()),
    StructField("registros_actualizados", LongType()),
    StructField("registros_borrados", LongType()),
    StructField("registros_escritos", LongType()),
    StructField("codigo_error", StringType()),
    StructField("mensaje_error", StringType()),
    StructField("detalle", StringType()),
    StructField("registrado_en", TimestampType()),
])

LAYERS = {"ORQUESTACION", "BRONZE", "SILVER", "GOLD", "MANTENIMIENTO"}
EVENT_TYPES = {"INICIO", "FIN", "AVISO"}
TRIGGER_TYPES = {"SCHEDULED", "MANUAL", "EVENT", "DEPENDENCY"}
_STATUS_BY_EVENT = {"INICIO": {"EN_PROCESO"}, "FIN": {"OK", "ERROR"}, "AVISO": {"OK"}}


def _empty_to_none(v):
    if v is None or (isinstance(v, str) and v.strip() in ("", "N/A")):
        return None
    return v


def _to_long(v):
    v = _empty_to_none(v)
    return None if v is None else int(float(v))


def summarize_error(message, limit=4000):
    """Deja el error legible para el log: saca las lineas del stack de Java y pone primero la causa raiz
    ('Caused by'), que en Spark queda al final y se perdia al cortar el texto."""
    text = str(message)
    lines = [l for l in text.splitlines()
             if l.strip() and not l.strip().startswith("at ") and not re.match(r"^\s*\.\.\. \d+ more", l)]
    if not lines:
        return text[:limit]
    causes = [l.strip() for l in lines if l.strip().startswith("Caused by:")]
    parts = [lines[0].strip()]
    if causes:
        parts.append("Causa raiz: " + causes[-1][len("Caused by:"):].strip())
    parts += [l.strip() for l in lines[1:] if l.strip() not in causes]
    return "\n".join(parts)[:limit]


def categorize_error(message):
    m = (message or "").lower()
    if "caida_volumen" in m:
        return "CAIDA_VOLUMEN"
    if "timeout" in m or "timed out" in m:
        return "TIMEOUT"
    if "ancient_datetime" in m or "rebase" in m:
        return "DATOS"
    if "schema" in m or "cannot resolve" in m or "column" in m:
        return "SCHEMA_MISMATCH"
    if "permission" in m or "access denied" in m or "forbidden" in m:
        return "PERMISOS"
    if "connection" in m or "unable to connect" in m:
        return "CONN_ERROR"
    return "OTRO"


def log_event(execution_id, layer, event_type, status, process, run_id=None, parent_run_id=None,
              table_id=None, trigger_type=None, source_system=None, source_table=None,
              target_table=None, process_date=None, start_time=None, end_time=None,
              rows_read=None, rows_inserted=None, rows_updated=None,
              rows_deleted=None, rows_written=None, error_code=None,
              error_message=None, detail=None):
    """Escribe un evento en t_int_log_eventos. Si falla, la excepcion se propaga (regla 5)."""
    if layer not in LAYERS:
        raise ValueError(f"capa invalida: {layer}")
    if event_type not in EVENT_TYPES or status not in _STATUS_BY_EVENT[event_type]:
        raise ValueError(f"combinacion invalida tipo_evento={event_type} estado={status}")
    trigger_type = _empty_to_none(trigger_type)
    if trigger_type is not None and trigger_type not in TRIGGER_TYPES:
        raise ValueError(f"trigger_type invalido: {trigger_type}")
    error_message = _empty_to_none(error_message)
    if error_message:
        error_message = summarize_error(error_message)
    if status == "ERROR" and error_message and not _empty_to_none(error_code):
        error_code = categorize_error(error_message)
    if isinstance(detail, (dict, list)):
        detail = json.dumps(detail, ensure_ascii=False, default=str)
    row = [(
        str(uuid.uuid4()), execution_id, _empty_to_none(table_id), _empty_to_none(run_id),
        _empty_to_none(parent_run_id), process, layer, event_type, status, trigger_type, ENVIRONMENT,
        _empty_to_none(source_system), _empty_to_none(source_table), _empty_to_none(target_table),
        parse_process_date(process_date) if _empty_to_none(process_date) else None,
        parse_datetime(start_time), parse_datetime(end_time),
        _to_long(rows_read), _to_long(rows_inserted), _to_long(rows_updated),
        _to_long(rows_deleted), _to_long(rows_written),
        _empty_to_none(None if error_code is None else str(error_code)), error_message,
        _empty_to_none(detail), now_ar(),
    )]
    spark.createDataFrame(row, schema=SCHEMA_LOG).write.format("delta").mode("append").save(LOG_PATH)
    print(f"LOG {layer} {event_type} {status} | {process} | {target_table}")
    # La app lee el log por el SQL endpoint, que se sincroniza con atraso: se pide al registrar cada INICIO y FIN
    # para que las corridas en curso se vean enseguida (como maximo una vez cada 30 s por sesion).
    if event_type in ("INICIO", "FIN"):
        refresh_sql_endpoint(min_interval_seconds=30)

# CELL
# ---------- Lectura de configuracion (desde la app) ----------
def read_table_configs(active_only=True):
    """Tablas del integrador con los nombres de columna del contrato (id_tabla, ...).
    Por defecto solo las activas en este ambiente; el mantenimiento usa todas."""
    t = (spark.read.format("delta").load(APP_TABLES_PATH)
         .withColumn("id_tabla", F.lower(F.col("id").cast("string"))).drop("id"))
    if active_only and ENVIRONMENT == "PROD":
        prod_enabled = (spark.read.format("delta").load(APP_PROD_ENABLEMENT_PATH)
                        .where("activo = true").select(F.lower("tabla_id").alias("id_tabla")).distinct())
        t = t.join(prod_enabled, "id_tabla", "inner")
    elif active_only:
        t = t.where("activo_dev = true")
    # Extension de base de datos (1 a 1 con la tabla); vacia para otras familias de origen.
    db_ext = (spark.read.format("delta").load(APP_DB_SOURCE_PATH)
              .select(F.lower("tabla_id").alias("id_tabla"), "base", "esquema", "tabla", "filtro_origen", "usar_nolock"))
    t = t.join(db_ext, "id_tabla", "left")
    # Extension de archivos; el espejo de la app no existe hasta que se carga la primera fila.
    file_columns = ["contenedor", "carpeta", "patron_archivo", "formato", "delimitador", "con_encabezado", "hoja_excel",
                    "coleccion_json"]
    try:
        file_ext = spark.read.format("delta").load(APP_FILE_SOURCE_PATH)
        # Columnas agregadas despues (por ejemplo hoja_excel) pueden tardar en llegar al espejo.
        file_ext = file_ext.select(F.lower("tabla_id").alias("id_tabla"),
                                   *[F.col(c) if c in file_ext.columns else F.lit(None).cast("string").alias(c)
                                     for c in file_columns])
        t = t.join(file_ext, "id_tabla", "left")
    except Exception as e:
        if "Path does not exist" not in str(e) and "is not a Delta table" not in str(e):
            raise
        for c in file_columns:
            t = t.withColumn(c, F.lit(None).cast("boolean" if c == "con_encabezado" else "string"))
    return t.drop("clave", "owner_id", "activo_dev")


def read_schedules():
    """Horarios activos de este ambiente: id_tabla, hora_minuto."""
    return (spark.read.format("delta").load(APP_SCHEDULES_PATH)
            .where((F.col("ambiente") == ENVIRONMENT) & (F.col("activo") == True))
            .select(F.col("tabla_id").alias("id_tabla"), "hora_minuto"))


def read_connections():
    """nombre_conexion -> {id_conexion, tipo_origen, ...} de las conexiones activas de este ambiente."""
    rows = (spark.read.format("delta").load(APP_CONNECTIONS_PATH)
            .where((F.col("ambiente") == ENVIRONMENT) & (F.col("activo") == True)).collect())
    return {r["nombre_conexion"]: {**r.asDict(), "id_conexion": r["id_conexion_fabric"]} for r in rows}


def last_successful_loads():
    """id_tabla -> fecha_fin de la ultima carga SILVER OK que dejo la tabla Silver creada (reemplaza contiene_datos, D06).
    Las cargas sin datos no cuentan: si la primera carga vino vacia, Silver todavia no existe."""
    rows = (spark.read.format("delta").load(LOG_PATH)
            .where("capa = 'SILVER' AND tipo_evento = 'FIN' AND estado = 'OK' AND id_tabla IS NOT NULL")
            .where("coalesce(get_json_object(detalle, '$.sin_datos'), 'false') <> 'true'")
            .groupBy("id_tabla").agg(F.max("fecha_fin").alias("ultima")).collect())
    return {r["id_tabla"]: r["ultima"] for r in rows}


SCHEMA_STATE = StructType([
    StructField("id_tabla", StringType(), False),
    StructField("columna_incremental", StringType()),
    StructField("tipo_incremental", StringType()),
    StructField("marca", StringType()),
    StructField("id_ejecucion", StringType()),
    StructField("actualizado_en", TimestampType()),
])

# Metricas de Spark por corrida y perfil sugerido por tabla (nb_int_metricas_spark). Los double se guardan como
# decimal(18,1) porque el conector de la app los lee por el SQL endpoint. nb_int_setup_control las crea vacias: el
# conector de la app falla si alguna de sus tablas no existe.
SCHEMA_SPARK_METRICS = StructType([
    StructField("spark_app_id", StringType(), False), StructField("livy_id", StringType()),
    StructField("id_tabla", StringType()), StructField("id_ejecucion", StringType()),
    StructField("fecha", TimestampType()), StructField("estado_silver", StringType()),
    StructField("perfil_computo", StringType()), StructField("environment_id", StringType()),
    StructField("filas_leidas", LongType()), StructField("duracion_spark_s", LongType()),
    StructField("n_executors", LongType()), StructField("cores_por_executor", LongType()),
    StructField("mem_pico_pct", DoubleType()), StructField("heap_pico_gb", DoubleType()),
    StructField("spill_disco_mb", DoubleType()), StructField("spill_memoria_mb", DoubleType()),
    StructField("gc_pct", DoubleType()), StructField("cpu_pct", DoubleType()),
    StructField("entrada_mb", DoubleType()), StructField("medido_en", TimestampType()),
])
SCHEMA_PROFILE_SUGGESTION = StructType([
    StructField("id_tabla", StringType(), False), StructField("perfil_actual", StringType()),
    StructField("perfil_sugerido", StringType()), StructField("accion", StringType()),
    StructField("motivo", StringType()), StructField("corridas_evaluadas", LongType()),
    StructField("mem_pico_pct_max", DoubleType()), StructField("spill_disco_mb_total", DoubleType()),
    StructField("ultima_corrida", TimestampType()), StructField("actualizado_en", TimestampType()),
])


def stored_schema(schema):
    """Esquema con el que se guarda: double -> decimal(18,1)."""
    return StructType([StructField(f.name, DecimalType(18, 1) if isinstance(f.dataType, DoubleType) else f.dataType,
                                   f.nullable) for f in schema.fields])


def read_state():
    """id_tabla -> marca de agua de la ultima carga Silver OK (multiorigen.md, seccion 4)."""
    if not DeltaTable.isDeltaTable(spark, STATE_PATH):
        return {}
    return {r["id_tabla"]: r.asDict() for r in spark.read.format("delta").load(STATE_PATH).collect()}


def save_state(table_id, column, kind, watermark, execution_id):
    row = spark.createDataFrame([(table_id, column, kind, watermark, execution_id, now_ar())], SCHEMA_STATE)
    if not DeltaTable.isDeltaTable(spark, STATE_PATH):
        row.write.format("delta").save(STATE_PATH)
        return
    (DeltaTable.forPath(spark, STATE_PATH).alias("t")
     .merge(row.alias("s"), "t.id_tabla = s.id_tabla")
     .whenMatchedUpdateAll().whenNotMatchedInsertAll().execute())


def watermark_to_text(value):
    """Valor maximo de la columna incremental -> texto que se guarda y se usa en el WHERE del origen."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat(sep="T", timespec="microseconds")
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


def max_watermark(previous, new_value, kind):
    if previous is None:
        return new_value
    if kind == "fecha":
        return max(previous, new_value, key=lambda v: datetime.fromisoformat(v))
    from decimal import Decimal
    return max(previous, new_value, key=Decimal)


ENVIRONMENT_PREFIX = "env_int_"
EXTRACTOR_PREFIX = "pl_int_ext_"


def _items_with_prefix(api_type, prefix):
    """sufijo del nombre -> {id, nombre} de los items del workspace cuyo nombre empieza con prefijo."""
    import requests
    token = notebookutils.credentials.getToken("pbi")
    r = requests.get(f"https://api.fabric.microsoft.com/v1/workspaces/{WORKSPACE_ID}/{api_type}",
                     headers={"Authorization": f"Bearer {token}"}, timeout=60)
    r.raise_for_status()
    return {e["displayName"][len(prefix):]: {"id": e["id"], "nombre": e["displayName"]}
            for e in r.json().get("value", []) if e["displayName"].startswith(prefix)}


def environments_by_profile():
    """perfil_computo -> environment env_int_<perfil>."""
    return _items_with_prefix("environments", ENVIRONMENT_PREFIX)


def extractors_by_source_type():
    """TIPO_ORIGEN -> pipeline pl_int_ext_<tipo> (contrato del extractor, multiorigen.md seccion 1)."""
    return {k.upper(): v for k, v in _items_with_prefix("dataPipelines", EXTRACTOR_PREFIX).items()}


def current_identity():
    """Identidad con la que corre la notebook (usuario, service principal o identidad del workspace), segun el token.
    Se registra en el log para detectar corridas de PROD que quedaron a nombre de una persona."""
    import base64
    import requests
    try:
        token = notebookutils.credentials.getToken("pbi")
        payload = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        if claims.get("upn") or claims.get("unique_name"):
            return f"usuario:{claims.get('upn') or claims.get('unique_name')}"
        oid = claims.get("oid")
        ws = requests.get(f"https://api.fabric.microsoft.com/v1/workspaces/{WORKSPACE_ID}",
                          headers={"Authorization": f"Bearer {token}"}, timeout=30).json()
        if oid and oid == (ws.get("workspaceIdentity") or {}).get("servicePrincipalId"):
            return "identidad_del_workspace"
        return f"service_principal:{oid}"
    except Exception as e:
        return f"desconocida ({type(e).__name__})"


def running_orchestrations(current_run_id, hours=12):
    """Filtros de las otras orquestaciones que siguen corriendo (INICIO sin FIN en el log y, segun la API de Fabric,
    todavia en curso). Sirve para no lanzar dos cargas de la misma tabla a la vez: comparten staging y la
    segunda decidiria 'primera carga' antes de que la primera cree Silver (falso D06)."""
    import requests
    since = now_ar() - timedelta(hours=hours)
    orch = (spark.read.format("delta").load(LOG_PATH)
            .where((F.col("capa") == "ORQUESTACION") & (F.col("fecha_inicio") >= F.lit(since))))
    started = orch.where("tipo_evento = 'INICIO'").select("id_ejecucion", "run_id", "detalle")
    finished = orch.where("tipo_evento = 'FIN'").select("id_ejecucion")
    pending = [r for r in started.join(finished, "id_ejecucion", "left_anti").collect()
               if r["run_id"] and r["run_id"].lower() != (current_run_id or "").lower()]
    if not pending:
        return []
    orchestrator = _items_with_prefix("dataPipelines", "pl_int_orquestador").get("")
    if orchestrator is None:
        return []
    token = notebookutils.credentials.getToken("pbi")
    running = []
    for r in pending:
        resp = requests.get(f"https://api.fabric.microsoft.com/v1/workspaces/{WORKSPACE_ID}/items/{orchestrator['id']}"
                            f"/jobs/instances/{r['run_id']}", headers={"Authorization": f"Bearer {token}"}, timeout=60)
        if resp.status_code == 200 and resp.json().get("status") in ("InProgress", "NotStarted"):
            detail = json.loads(r["detalle"] or "{}")
            running.append({"run_id": r["run_id"], "filtros": detail.get("filtros", {})})
    return running


_last_sql_refresh = 0.0


def refresh_sql_endpoint(min_interval_seconds=0):
    """Sincroniza el SQL endpoint de lh_int_control para que la app vea el log al instante.
    Es best-effort: si falla, la carga no se ve afectada; la app lo verá con la sincronización automática.
    Con min_interval_seconds no repite el pedido si ya se hizo hace menos de ese tiempo en esta sesion."""
    import requests
    import time
    global _last_sql_refresh
    if min_interval_seconds and time.monotonic() - _last_sql_refresh < min_interval_seconds:
        return
    _last_sql_refresh = time.monotonic()
    try:
        props = notebookutils.lakehouse.getWithProperties(_vl.lh_control)["properties"]
        endpoint_id = props["sqlEndpointProperties"]["id"]
        token = notebookutils.credentials.getToken("pbi")
        r = requests.post(
            f"https://api.fabric.microsoft.com/v1/workspaces/{WORKSPACE_ID}/sqlEndpoints/{endpoint_id}/refreshMetadata",
            headers={"Authorization": f"Bearer {token}"}, json={}, timeout=60)
        print(f"Refresh SQL endpoint: HTTP {r.status_code}")
    except Exception as e:
        print(f"AVISO: no se pudo refrescar el SQL endpoint: {e}")
