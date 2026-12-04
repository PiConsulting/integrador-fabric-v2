# CELL
%run "/nb_int_utils"

# CELL PARAMETERS
bronze_retention_days = "7"
dry_run = "0"              # 1 = solo informa lo que borraria (para revisar a mano); la programacion corre con 0
run_id = ""
trigger_type = ""           # vacio = se detecta (la programacion de Fabric no puede pasar parametros)

# CELL
# Mantenimiento de las tablas del integrador (multiorigen.md, seccion 7).
# Solo toca tablas registradas en la app: nunca otras tablas de lh_bronze / lh_silver.
import requests

PROCESS_NAME = "nb_int_mantenimiento"
VACUUM_RETENTION_HOURS = 168  # 7 dias: minimo que Delta permite sin desactivar el chequeo de retencion


def detect_trigger_type():
    """SCHEDULED si la corrida en curso de este notebook la lanzo la programacion; si no, MANUAL."""
    try:
        nb_id = notebookutils.notebook.get(PROCESS_NAME)["id"]
        r = requests.get(f"https://api.fabric.microsoft.com/v1/workspaces/{WORKSPACE_ID}/items/{nb_id}/jobs/instances",
                         headers={"Authorization": f"Bearer {notebookutils.credentials.getToken('pbi')}"}, timeout=60)
        r.raise_for_status()
        running_jobs = [j for j in r.json().get("value", []) if j.get("status") in ("InProgress", "NotStarted")]
        if running_jobs and all(j.get("invokeType") == "Scheduled" for j in running_jobs):
            return "SCHEDULED"
    except Exception as e:
        print(f"AVISO: no se pudo detectar el tipo de disparo: {e}")
    return "MANUAL"


trigger_type = trigger_type or detect_trigger_type()
print("Disparo:", trigger_type)
days = int(bronze_retention_days)
is_dry_run = dry_run == "1"
cutoff = now_ar().date() - timedelta(days=days)
exec_id = str(uuid.uuid4())
start_ts = now_ar()
base_log = dict(execution_id=exec_id, process=PROCESS_NAME, run_id=run_id, trigger_type=trigger_type)
log_event(layer="MANTENIMIENTO", event_type="INICIO", status="EN_PROCESO", start_time=start_ts,
          detail={"dias_retencion_bronze": days, "limite": cutoff.isoformat(), "simular": is_dry_run,
                  "identidad": current_identity()}, **base_log)


def maintain_table(path, delete_old):
    """Devuelve las metricas de una tabla. Si delete_old, aplica la retencion por _fecha_proceso
    conservando siempre la ultima carga (aunque tenga mas de N dias)."""
    if not DeltaTable.isDeltaTable(spark, path):
        return {"existe": False}
    dt = DeltaTable.forPath(spark, path)
    m = {"existe": True}
    if delete_old:
        df = dt.toDF()
        last_load_date = df.agg(F.max("_fecha_proceso")).collect()[0][0]
        cond = (F.col("_fecha_proceso") < F.lit(cutoff)) & (F.col("_fecha_proceso") < F.lit(last_load_date))
        m["filas_a_borrar"] = df.where(cond).count() if last_load_date else 0
        if not is_dry_run and m["filas_a_borrar"]:
            dt.delete(cond)
    if not is_dry_run:
        dt.optimize().executeCompaction()
        dt.vacuum(VACUUM_RETENTION_HOURS)
    return m


results, errors = {}, {}
for cfg in [r.asDict() for r in read_table_configs(active_only=False).collect()]:
    try:
        schema = target_schema(cfg)
        results[cfg["id_tabla"]] = {
            "tabla": process_name(cfg),
            "bronze": maintain_table(table_path(LH_BRONZE_ID, schema, bronze_table_name(cfg)), True),
            "staging": maintain_table(table_path(LH_BRONZE_ID, SCHEMA_STAGING, staging_table_name(cfg)), False),
            "silver": maintain_table(table_path(LH_SILVER_ID, schema, silver_table_name(cfg)), False),
        }
        print(cfg["id_tabla"], results[cfg["id_tabla"]])
    except Exception as e:
        errors[cfg.get("id_tabla")] = str(e)[:500]
        print("ERROR", cfg.get("id_tabla"), e)

deleted_rows = sum(r["bronze"].get("filas_a_borrar", 0) for r in results.values())

# Marcas de agua de tablas que ya no existen en la app (por ejemplo, tablas de prueba borradas).
if DeltaTable.isDeltaTable(spark, STATE_PATH):
    current_tables = read_table_configs(active_only=False).select("id_tabla")
    orphans = spark.read.format("delta").load(STATE_PATH).join(current_tables, "id_tabla", "left_anti")
    orphan_ids = [r["id_tabla"] for r in orphans.select("id_tabla").collect()]
    if orphan_ids and not is_dry_run:
        DeltaTable.forPath(spark, STATE_PATH).delete(F.col("id_tabla").isin(orphan_ids))
    print(f"Marcas de agua huerfanas: {len(orphan_ids)}")
else:
    orphan_ids = []
message = f"Mantenimiento con errores en {len(errors)} tablas" if errors else None
log_event(layer="MANTENIMIENTO", event_type="FIN", status="ERROR" if errors else "OK",
          start_time=start_ts, end_time=now_ar(), rows_deleted=0 if is_dry_run else deleted_rows,
          error_message=message, error_code="MANTENIMIENTO" if errors else None,
          detail={"simular": is_dry_run, "filas_bronze_a_borrar": deleted_rows, "marcas_huerfanas": len(orphan_ids),
                   "tablas": results, "errores": errors},
          **base_log)
refresh_sql_endpoint()
if errors:
    raise RuntimeError(f"{message}: {errors}")

# CELL
# Control de identidad (multiorigen.md, seccion 14): las programaciones de los pipelines del integrador deben ser del
# service principal aplicado desde la app (una programacion corre con su duenio) y ninguna notebook nb_int_* debe estar
# programada directamente. Solo informa (AVISO); no cambia nada.
def check_identity():
    sp_row = (spark.read.format("delta").load(LOG_PATH)
              .where("proceso = 'nb_int_identidad' AND tipo_evento = 'FIN' AND estado = 'OK'")
              .where("get_json_object(detalle, '$.accion') = 'identidad_aplicar'")
              .orderBy(F.col("fecha_fin").desc())
              .select(F.get_json_object("detalle", "$.service_principal.object_id").alias("oid")).first())
    if not sp_row or not sp_row["oid"]:
        return ["No hay un service principal aplicado: configuralo y aplicalo desde la app (Ambientes)."]
    sp_oid = sp_row["oid"].lower()
    headers = {"Authorization": f"Bearer {notebookutils.credentials.getToken('pbi')}"}
    base = f"https://api.fabric.microsoft.com/v1/workspaces/{WORKSPACE_ID}"
    problems = []
    for prefix, api_type, job_type in (("pl_int_", "dataPipelines", "Pipeline"), ("nb_int_", "notebooks", "RunNotebook")):
        for suffix, item in _items_with_prefix(api_type, prefix).items():
            r = requests.get(f"{base}/items/{item['id']}/jobs/{job_type}/schedules", headers=headers, timeout=60)
            r.raise_for_status()
            for s in r.json().get("value", []):
                owner = (s.get("owner") or {}).get("id", "").lower()
                if job_type == "RunNotebook":
                    problems.append(f"La notebook {item['nombre']} esta programada directamente (corre con el duenio de "
                                    "la programacion): programar el pipeline que la envuelve.")
                elif owner != sp_oid:
                    problems.append(f"La programacion de {item['nombre']} esta a nombre de {owner} y no del service "
                                    f"principal {sp_oid}: alguien la modifico. Aplicar la identidad desde la app (Ambientes).")
    return problems


try:
    identity_problems = check_identity()
except Exception as e:
    identity_problems = [f"No se pudo controlar la identidad de las programaciones: {str(e)[:300]}"]
print("Control de identidad:", identity_problems or "OK")
if identity_problems:
    log_event(layer="MANTENIMIENTO", event_type="AVISO", status="OK", process=PROCESS_NAME, execution_id=exec_id,
              run_id=run_id, trigger_type=trigger_type,
              detail={"aviso": " | ".join(identity_problems)[:3000], "control": "identidad"})

# CELL
# Metricas de Spark por tabla y perfil sugerido. Es un paso aparte: si falla, la limpieza ya quedo hecha.
try:
    print(notebookutils.notebook.run("nb_int_metricas_spark", 1800, {"run_id": run_id, "trigger_type": trigger_type}))
except Exception as e:
    log_event(layer="MANTENIMIENTO", event_type="AVISO", status="OK", process="nb_int_metricas_spark",
              execution_id=exec_id, run_id=run_id, trigger_type=trigger_type,
              detail={"aviso": f"No se pudieron calcular las metricas de Spark: {str(e)[:500]}"})

# CELL
notebookutils.notebook.exit(json.dumps({"estado": "OK", "simular": is_dry_run, "filas_bronze_a_borrar": deleted_rows}))
