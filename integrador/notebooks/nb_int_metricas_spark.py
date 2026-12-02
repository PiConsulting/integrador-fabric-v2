# CELL
%run "/nb_int_utils"

# CELL PARAMETERS
days = "3"                 # corridas del log a medir (hacia atras)
rule_runs = "5"            # ultimas N corridas por tabla que evalua la regla
min_runs = "3"             # minimo de corridas medidas para sugerir un cambio
run_id = ""
trigger_type = "MANUAL"

# CELL
# Uso de computo Spark por tabla y perfil sugerido (multiorigen.md, seccion 7).
# Cada tabla corre en su propia sesion de Spark (sin alta concurrencia), asi que todo lo que mide la
# sesion corresponde a esa tabla. El vinculo lo deja nb_int_procesar_tabla en el log (detalle.spark_app_id).
import requests
import time
from concurrent.futures import ThreadPoolExecutor
from pyspark.sql.types import DoubleType

PROCESS_NAME = "nb_int_metricas_spark"
METRICS_PATH = table_path(LH_CONTROL_ID, "dbo", "t_int_metricas_spark")
SUGGESTION_PATH = table_path(LH_CONTROL_ID, "dbo", "t_int_perfil_sugerido")
PROFILE_ORDER = ["small", "medium", "large"]
# Umbrales de la regla
MEM_HIGH_PCT, MEM_LOW_PCT = 85.0, 30.0
RUNS_TO_SCALE_UP = 2

N_DAYS, N_RULE, N_MIN = int(days), int(rule_runs), int(min_runs)
exec_id = str(uuid.uuid4())
start_ts = now_ar()
base_log = dict(execution_id=exec_id, process=PROCESS_NAME, run_id=run_id, trigger_type=trigger_type)
log_event(layer="MANTENIMIENTO", event_type="INICIO", status="EN_PROCESO", start_time=start_ts,
          detail={"dias": N_DAYS, "corridas_regla": N_RULE, "min_corridas": N_MIN}, **base_log)

# CELL
# ---------- Corridas del log con sesion de Spark, todavia sin medir ----------
cutoff = now_ar() - timedelta(days=N_DAYS)
log = (spark.read.format("delta").load(LOG_PATH)
       .where((F.col("tipo_evento") == "FIN") & F.col("capa").isin("BRONZE", "SILVER")
              & (F.col("registrado_en") >= F.lit(cutoff)) & F.col("id_tabla").isNotNull())
       .withColumn("spark_app_id", F.get_json_object("detalle", "$.spark_app_id"))
       .where(F.col("spark_app_id").isNotNull()))
runs = (log.groupBy("spark_app_id", "id_tabla", "id_ejecucion")
        .agg(F.max(F.when(F.col("capa") == "SILVER", F.col("estado"))).alias("estado_silver"),
             F.max(F.when(F.col("capa") == "SILVER", F.col("registros_leidos"))).alias("filas_leidas"),
             F.max(F.get_json_object("detalle", "$.perfil_computo")).alias("perfil_computo"),
             F.max(F.get_json_object("detalle", "$.environment_id")).alias("environment_id"),
             F.max("registrado_en").alias("fecha")))
if DeltaTable.isDeltaTable(spark, METRICS_PATH):
    measured = spark.read.format("delta").load(METRICS_PATH).select("spark_app_id")
    runs = runs.join(measured, "spark_app_id", "left_anti")
pending = [r.asDict() for r in runs.collect()]
print(f"Corridas pendientes de medir: {len(pending)}")

# CELL
# ---------- Metricas de cada sesion (API de historial de Spark de Fabric) ----------
TOKEN = notebookutils.credentials.getToken("pbi")
API = f"https://api.fabric.microsoft.com/v1/workspaces/{WORKSPACE_ID}"
NB_ID = notebookutils.notebook.get("nb_int_procesar_tabla")["id"]


def api_get(url):
    for attempt in range(3):
        r = requests.get(url if url.startswith("http") else API + url,
                         headers={"Authorization": f"Bearer {TOKEN}"}, timeout=60)
        if r.status_code in (429, 500, 502, 503, 504) and attempt < 2:
            time.sleep(min(float(r.headers.get("Retry-After", 5)), 30))
            continue
        r.raise_for_status()
        return r.json()


sessions, url = {}, f"/notebooks/{NB_ID}/livySessions"
while url:
    page = api_get(url)
    for s in page.get("value", []):
        if s.get("sparkApplicationId"):
            sessions[s["sparkApplicationId"]] = s
    url = page.get("continuationUri")
print(f"Sesiones de nb_int_procesar_tabla en Fabric: {len(sessions)}")


def measure(c):
    s = sessions.get(c["spark_app_id"])
    if s is None:
        return None, f"{c['spark_app_id']}: la sesion no aparece en la API (todavia o ya no)"
    api_base = f"/notebooks/{NB_ID}/livySessions/{s['livyId']}/applications/{c['spark_app_id']}"
    try:
        executors = [e for e in api_get(api_base + "/allexecutors") if e.get("id") != "driver"]
        stages = api_get(api_base + "/stages")
    except Exception as e:
        return None, f"{c['spark_app_id']}: {str(e)[:200]}"
    pct = [100.0 * (e.get("peakMemoryMetrics") or {}).get("OnHeapUnifiedMemory", 0) / e["maxMemory"]
           for e in executors if e.get("maxMemory")]
    run_ms = sum(x.get("executorRunTime", 0) for x in stages)
    return {
        **c,
        "livy_id": s["livyId"],
        "duracion_spark_s": int((s.get("runningDuration") or {}).get("value") or 0),
        "n_executors": len(executors),
        "cores_por_executor": max((e.get("totalCores", 0) for e in executors), default=0),
        "mem_pico_pct": round(max(pct), 1) if pct else None,
        "heap_pico_gb": round(max(((e.get("peakMemoryMetrics") or {}).get("JVMHeapMemory", 0) for e in executors), default=0) / 2**30, 2),
        "spill_disco_mb": round(sum(x.get("diskBytesSpilled", 0) for x in stages) / 2**20, 1),
        "spill_memoria_mb": round(sum(x.get("memoryBytesSpilled", 0) for x in stages) / 2**20, 1),
        "gc_pct": round(100.0 * sum(x.get("jvmGcTime", 0) for x in stages) / run_ms, 1) if run_ms else None,
        "cpu_pct": round(100.0 * sum(x.get("executorCpuTime", 0) for x in stages) / 1e6 / run_ms, 1) if run_ms else None,
        "entrada_mb": round(sum(x.get("inputBytes", 0) for x in stages) / 2**20, 1),
        "medido_en": now_ar(),
    }, None


with ThreadPoolExecutor(max_workers=8) as pool:
    results = list(pool.map(measure, pending))
rows = [r for r, _ in results if r]
errors = [e for _, e in results if e]
print(f"Medidas: {len(rows)} | sin medir: {len(errors)}")
for e in errors[:10]:
    print("  ", e)

# CELL
# ---------- Guardar metricas ----------
SCHEMA_METRICS = StructType([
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
def to_decimal(df):
    """double -> decimal(18,1): el conector de la app (SQL endpoint) los expone como decimal."""
    for c in df.schema.fields:
        if isinstance(c.dataType, DoubleType):
            df = df.withColumn(c.name, F.round(F.col(c.name), 1).cast("decimal(18,1)"))
    return df


if rows:
    df = to_decimal(spark.createDataFrame([tuple(f.get(c.name) for c in SCHEMA_METRICS) for f in rows], SCHEMA_METRICS))
    if DeltaTable.isDeltaTable(spark, METRICS_PATH):
        (DeltaTable.forPath(spark, METRICS_PATH).alias("t").merge(df.alias("s"), "t.spark_app_id = s.spark_app_id")
         .whenMatchedUpdateAll().whenNotMatchedInsertAll().execute())
    else:
        df.write.format("delta").save(METRICS_PATH)

# CELL
# ---------- Regla: perfil sugerido por tabla ----------
def neighbor_profile(profile, step):
    i = PROFILE_ORDER.index(profile) + step
    return PROFILE_ORDER[i] if 0 <= i < len(PROFILE_ORDER) else None


def suggest_profile(profile, rs):
    """rs: ultimas corridas medidas de la tabla con su perfil actual (la mas reciente primero)."""
    n = len(rs)
    if n < N_MIN:
        return "SIN_DATOS", profile, f"{n} de {N_MIN} corridas medidas con el perfil {profile}."
    mem = [r["mem_pico_pct"] for r in rs if r["mem_pico_pct"] is not None]
    mem_max = max(mem) if mem else None
    stressed_runs = [r for r in rs if (r["spill_disco_mb"] or 0) > 0 or (r["mem_pico_pct"] or 0) >= MEM_HIGH_PCT]
    if len(stressed_runs) >= RUNS_TO_SCALE_UP:
        reason = (f"En {len(stressed_runs)} de {n} corridas faltó memoria (spill a disco o memoria pico ≥ {MEM_HIGH_PCT:.0f} %; "
                  f"pico {mem_max} %).")
        target = neighbor_profile(profile, 1)
        return ("SUBIR", target, reason) if target else ("REVISAR", profile, reason + " Ya está en large.")
    underused = all((r["spill_disco_mb"] or 0) == 0 and r["mem_pico_pct"] is not None
                    and r["mem_pico_pct"] < MEM_LOW_PCT and (r["n_executors"] or 0) <= 1 for r in rs)
    if underused and neighbor_profile(profile, -1):
        return ("BAJAR", neighbor_profile(profile, -1),
                f"En las {n} corridas usó 1 executor, sin spill, con memoria pico máxima de {mem_max} % "
                f"(< {MEM_LOW_PCT:.0f} %).")
    return "MANTENER", profile, f"Uso acorde al perfil en las últimas {n} corridas (memoria pico máxima {mem_max} %)."


suggestions = []
if DeltaTable.isDeltaTable(spark, METRICS_PATH):
    history = spark.read.format("delta").load(METRICS_PATH).where("estado_silver = 'OK'")
    tables = read_table_configs(active_only=False).select("id_tabla", "perfil_computo").collect()
    by_table = {}
    for r in history.orderBy(F.col("fecha").desc()).collect():
        by_table.setdefault(r["id_tabla"], []).append(r.asDict())
    for t in tables:
        rs = [r for r in by_table.get(t["id_tabla"], []) if r["perfil_computo"] == t["perfil_computo"]][:N_RULE]
        action, suggested, reason = suggest_profile(t["perfil_computo"], rs)
        mem = [r["mem_pico_pct"] for r in rs if r["mem_pico_pct"] is not None]
        suggestions.append((t["id_tabla"], t["perfil_computo"], suggested, action, reason, len(rs),
                            float(max(mem)) if mem else None, float(sum(r["spill_disco_mb"] or 0 for r in rs)),
                            max((r["fecha"] for r in rs), default=None), now_ar()))
    SCHEMA_SUGGESTION = StructType([
        StructField("id_tabla", StringType(), False), StructField("perfil_actual", StringType()),
        StructField("perfil_sugerido", StringType()), StructField("accion", StringType()),
        StructField("motivo", StringType()), StructField("corridas_evaluadas", LongType()),
        StructField("mem_pico_pct_max", DoubleType()), StructField("spill_disco_mb_total", DoubleType()),
        StructField("ultima_corrida", TimestampType()), StructField("actualizado_en", TimestampType()),
    ])
    (to_decimal(spark.createDataFrame(suggestions, SCHEMA_SUGGESTION)).write.format("delta").mode("overwrite")
     .option("overwriteSchema", "true").save(SUGGESTION_PATH))
for s in suggestions:
    print(s[0], s[1], "->", s[2], s[3], "|", s[4])

# CELL
summary = {"medidas": len(rows), "sin_medir": len(errors), "errores": errors[:20],
           "acciones": dict(Counter(s[3] for s in suggestions))}
log_event(layer="MANTENIMIENTO", event_type="FIN", status="OK", start_time=start_ts, end_time=now_ar(),
          detail=summary, **base_log)
refresh_sql_endpoint()
notebookutils.notebook.exit(json.dumps(summary, ensure_ascii=False, default=str))
