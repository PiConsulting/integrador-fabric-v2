# CELL
%run "/nb_int_utils"

# CELL PARAMETERS
table_config_json = ""
execution_id = ""
run_id = ""
parent_run_id = ""
process_date = ""
start_time = ""
trigger_type = "MANUAL"
layer = "BRONZE"
error_message = ""
error_code = ""

# CELL
# Registra INICIO y FIN ERROR cuando falla una actividad del pipeline antes de llegar a nb_int_procesar_tabla
# (por ejemplo, el Copy). Mantiene la regla: todo INICIO tiene su FIN.
cfg = json.loads(table_config_json)
schema = target_schema(cfg)
target = f"lh_bronze.{schema}.{bronze_table_name(cfg)}" if layer == "BRONZE" else f"lh_silver.{schema}.{silver_table_name(cfg)}"
log_base = dict(execution_id=execution_id, process=process_name(cfg),
                run_id=run_id, parent_run_id=parent_run_id, table_id=cfg["id_tabla"], trigger_type=trigger_type,
                process_date=process_date, source_system=source_system(cfg),
                source_table=source_table(cfg), target_table=target)
start_ts = parse_datetime(start_time) or now_ar()
log_event(layer=layer, event_type="INICIO", status="EN_PROCESO", start_time=start_ts, **log_base)
log_event(layer=layer, event_type="FIN", status="ERROR", start_time=start_ts, end_time=now_ar(),
          error_message=error_message or "Error sin detalle", error_code=error_code, **log_base)
