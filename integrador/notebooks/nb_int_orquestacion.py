# CELL
%run "/nb_int_utils"

# CELL PARAMETERS
action = "INICIO"          # INICIO | FIN
run_id = ""
trigger_type = "MANUAL"
process_date = ""
project = ""               # filtros opcionales
database = ""
table_ids = ""             # lista separada por comas
time_from = ""             # HH:mm, hora de Argentina; vacio = sin filtro de horario
time_to = ""
execution_id = ""          # solo FIN
start_time = ""            # solo FIN
invalid_count = "0"        # solo FIN
foreach_result = ""        # solo FIN: Succeeded | Failed
raw_trigger_type = ""      # pipeline().TriggerType tal cual lo informa Fabric (diagnostico)

# CELL
PROCESS_NAME = "pl_int_orquestador"
from decimal import Decimal
filters = {k: v for k, v in dict(proyecto=project, base=database, id_tablas=table_ids, hora_desde=time_from, hora_hasta=time_to).items() if v}
if raw_trigger_type:
    filters["trigger_origen"] = raw_trigger_type


def _quote(name, source_type="SQLSERVER"):
    if source_type == "POSTGRESQL":
        return '"' + str(name).replace('"', '""') + '"'
    return "[" + str(name).replace("]", "]]") + "]"


def _get_process_date():
    return parse_process_date(process_date) if process_date else now_ar().date()


def _current_watermark(cfg, has_data, state):
    """Marca de agua utilizable: solo si ya hay una carga OK con la misma columna y tipo incremental."""
    col = (cfg.get("columna_incremental") or "").strip()
    table_state = state.get(cfg["id_tabla"]) or {}
    if (col and has_data and table_state.get("marca") is not None
            and (table_state.get("columna_incremental") or "").lower() == col.lower()
            and table_state.get("tipo_incremental") == cfg.get("tipo_incremental")):
        watermark = table_state["marca"]
        if cfg["tipo_incremental"] == "fecha" and not re.fullmatch(r"[0-9T:\-. ]+", watermark):
            raise ValueError(f"Marca de agua invalida para {cfg['nombre']}: {watermark}")
        return watermark
    return None


def build_source_query(cfg, has_data, state):
    """Devuelve (sql, modo_lectura, marca_desde, hasta_exclusivo) en el dialecto del origen (SQL Server o PostgreSQL).
    El filtro fijo se aplica siempre; la marca de agua solo si ya hay una carga OK con la misma columna incremental
    (si no, se lee todo). Tablas incrementales por fecha: se lee como maximo hasta el dia anterior a la fecha de
    proceso (D-1), tambien en la primera carga; asi la marca nunca pasa del final de D-1 y el dia siguiente retoma desde ahi."""
    kind = cfg["tipo_origen"]
    pg = kind == "POSTGRESQL"
    sql = f"SELECT * FROM {_quote(cfg['esquema'], kind)}.{_quote(cfg['tabla'], kind)}"
    if cfg.get("usar_nolock") and kind == "SQLSERVER":
        sql += " WITH (NOLOCK)"
    conditions = []
    filter_expr = (cfg.get("filtro_origen") or "").strip()
    if filter_expr:
        conditions.append(f"({filter_expr})")
    mode, until = "completa", None
    col = (cfg.get("columna_incremental") or "").strip()
    if col and cfg.get("tipo_incremental") == "fecha":
        until = _get_process_date().isoformat()  # exclusivo: < fecha_proceso 00:00
        conditions.append(f"{_quote(col, kind)} < TIMESTAMP '{until}'" if pg
                          else f"{_quote(col)} < CAST('{until}' AS datetime2)")
    watermark_from = _current_watermark(cfg, has_data, state)
    if watermark_from is not None:
        overlap = int(cfg.get("solape") or 0)
        if cfg["tipo_incremental"] == "fecha":
            conditions.append(f"{_quote(col, kind)} >= TIMESTAMP '{watermark_from}' - INTERVAL '{overlap} minutes'" if pg
                              else f"{_quote(col)} >= DATEADD(minute, -{overlap}, CAST('{watermark_from}' AS datetime2))")
        else:
            from_value = Decimal(watermark_from) - overlap
            conditions.append(f"{_quote(col, kind)} >= {from_value}")
        mode = "incremental"
    if conditions:
        sql += " WHERE " + " AND ".join(conditions)
    return sql, mode, watermark_from, until


def _to_utc(dt_local):
    """Fecha/hora local de Argentina (sin zona) -> texto UTC para los filtros de fecha de modificacion del Copy."""
    return (dt_local.replace(tzinfo=ZoneInfo(TIME_ZONE)).astimezone(ZoneInfo("UTC"))
            .strftime("%Y-%m-%dT%H:%M:%SZ"))


def build_file_read(cfg, has_data, state):
    """Devuelve (lectura, modo_lectura, marca_desde, hasta_exclusivo) para origenes de archivos (ADLS, S3).
    Incremental = archivos modificados desde la marca (menos el solape) hasta el inicio de la fecha de proceso (D-1).
    Sin incremental se leen todos los archivos que coinciden con la carpeta y el patron."""
    mode, until, watermark_from = "completa", None, None
    from_utc, until_utc = "1900-01-01T00:00:00Z", "2999-12-31T00:00:00Z"
    if is_file_incremental(cfg):
        fp = _get_process_date()
        until = fp.isoformat()
        until_utc = _to_utc(datetime(fp.year, fp.month, fp.day))
        watermark_from = _current_watermark(cfg, has_data, state)
        if watermark_from is not None:
            from_utc = _to_utc(datetime.fromisoformat(watermark_from) - timedelta(minutes=int(cfg.get("solape") or 0)))
            mode = "incremental"
    translator = {"type": "TabularTranslator", "typeConversion": True,
                  "typeConversionSettings": {"allowDataTruncation": False, "treatBooleanAsNumber": False}}
    if cfg.get("formato") == "JSON":
        # Bronze guarda cada archivo tal cual: los arreglos y objetos anidados quedan como texto JSON y se
        # desanidan al pasar a Silver (coleccion_json). Desanidar en el Copy perderia los campos de la raiz.
        translator.update(mapComplexValuesToString=True)
    file_read = {
        "contenedor": cfg["contenedor"],
        "carpeta": (cfg.get("carpeta") or "").strip("/"),
        "patron_archivo": (cfg.get("patron_archivo") or "").strip() or "*",
        "formato": cfg["formato"],
        "delimitador": cfg.get("delimitador") or ",",
        "con_encabezado": bool(cfg.get("con_encabezado")) if cfg.get("con_encabezado") is not None else True,
        "hoja_excel": (cfg.get("hoja_excel") or "").strip(),
        "modificado_desde": from_utc,
        "modificado_hasta": until_utc,
        "traductor": translator,
    }
    return file_read, mode, watermark_from, until


def select_tables(cfg_df, f):
    """Aplica los filtros de una orquestacion (proyecto, base, id_tablas, hora_desde/hasta) a la configuracion."""
    if f.get("proyecto"):
        cfg_df = cfg_df.where(F.col("proyecto") == f["proyecto"])
    if f.get("base"):
        cfg_df = cfg_df.where(F.col("base") == f["base"])
    if f.get("id_tablas"):
        cfg_df = cfg_df.where(F.col("id_tabla").isin([x.strip().lower() for x in f["id_tablas"].split(",") if x.strip()]))
    if f.get("hora_desde"):
        scheduled = (read_schedules()
                     .where(f"hora_minuto >= '{f['hora_desde']}' AND hora_minuto <= '{f.get('hora_hasta') or f['hora_desde']}'")
                     .select(F.lower("id_tabla").alias("id_tabla")).distinct())
        cfg_df = cfg_df.join(scheduled, "id_tabla", "inner")
    return cfg_df


def start_run():
    exec_id = str(uuid.uuid4())
    start_ts = now_ar()
    base_log = dict(execution_id=exec_id, process=PROCESS_NAME, run_id=run_id, trigger_type=trigger_type, process_date=process_date)
    log_event(layer="ORQUESTACION", event_type="INICIO", status="EN_PROCESO", start_time=start_ts,
              detail={"filtros": filters, "identidad": current_identity()}, **base_log)
    try:
        if trigger_type == "SCHEDULED" and not time_from:
            raise ValueError("Disparo programado sin horario: no se procesan todas las tablas por seguridad")
        all_cfg_df = read_table_configs()
        cfg_df = select_tables(all_cfg_df, filters)
        cfgs = [r.asDict() for r in cfg_df.collect()]
        # Tablas que otra orquestacion en curso esta cargando: se omiten (comparten staging y Silver).
        busy = {}
        if cfgs:
            for other in running_orchestrations(run_id):
                for r in select_tables(all_cfg_df, other["filtros"]).select("id_tabla").collect():
                    busy[r["id_tabla"]] = other["run_id"]
        connections = read_connections()
        environments = environments_by_profile()
        extractors = extractors_by_source_type()
        last_loads = last_successful_loads()
        state = read_state()

        tables, errors, skipped = [], {}, {}
        targets = Counter((target_schema(c), silver_table_name(c)) for c in cfgs if c.get("proyecto") and c.get("nombre"))
        for c in cfgs:
            err = validate_table_config(c, connections)
            if targets.get((target_schema(c), silver_table_name(c)), 0) > 1:
                err.append(f"Otra tabla activa genera el mismo destino Silver {silver_table_name(c)}")
            if err:
                errors[c.get("id_tabla") or c.get("nombre")] = err
                continue
            if c["id_tabla"] in busy:
                skipped[c["id_tabla"]] = f"Ya hay una carga en curso de esta tabla (run {busy[c['id_tabla']]}); se omite"
                continue
            has_data = c["id_tabla"] in last_loads
            env = environments.get(c["perfil_computo"])
            if env is None:
                errors[c["id_tabla"]] = [f"No existe el environment {ENVIRONMENT_PREFIX}{c['perfil_computo']} en el workspace"]
                continue
            ext = extractors.get(c["tipo_origen"])
            if ext is None:
                errors[c["id_tabla"]] = [f"No existe el extractor {EXTRACTOR_PREFIX}{c['tipo_origen'].lower()} en el workspace"]
                continue
            try:
                if is_file_source(c):
                    file_read, mode, watermark_from, until = build_file_read(c, has_data, state)
                    query = ""
                    if c["tipo_origen"] in KEY_VAULT_SOURCE_TYPES:
                        # La notebook extractora lee el service principal de Key Vault: viajan los NOMBRES de los secretos.
                        conn = connections[c["conector"]]
                        missing = [k for k in ("kv_url", "secreto_client_id", "secreto_client_secret", "secreto_tenant")
                                   if not conn.get(k)]
                        if missing:
                            raise ValueError(f"La conexion '{c['conector']}' no tiene configurado {missing} (Key Vault)")
                        file_read["credenciales"] = {k: conn[k] for k in ("kv_url", "secreto_client_id",
                                                                          "secreto_client_secret", "secreto_tenant")}
                else:
                    query, mode, watermark_from, until = build_source_query(c, has_data, state)
                    file_read = {}
            except Exception as e:
                errors[c["id_tabla"]] = [str(e)]
                continue
            cfg_serialized = {k: (v.isoformat() if isinstance(v, (datetime, date)) else v) for k, v in c.items()}
            cfg_serialized.update(modo_lectura=mode, marca_desde=watermark_from, hasta_exclusivo=until)
            tables.append({
                "id_tabla": c["id_tabla"],
                "proceso": process_name(c),
                "tipo_origen": c["tipo_origen"],
                "id_conexion": connections[c["conector"]]["id_conexion"],
                "base": c.get("base"),
                "perfil_computo": c["perfil_computo"],
                "env_id": env["id"],
                "env_name": env["nombre"],
                "id_extractor": ext["id"],
                "query": query,
                "lectura": file_read,
                "lh_bronze_id": LH_BRONZE_ID,
                "schema_staging": SCHEMA_STAGING,
                "tabla_staging": staging_table_name(c),
                "contiene_datos": "1" if has_data else "0",
                "cfg_json": json.dumps(cfg_serialized, ensure_ascii=False),
            })
        if errors:
            log_event(layer="ORQUESTACION", event_type="AVISO", status="OK",
                      detail={"tablas_invalidas": errors}, **base_log)
        if skipped:
            # No es un error: la tabla la esta cargando otra corrida y se procesa ahi.
            log_event(layer="ORQUESTACION", event_type="AVISO", status="OK",
                      detail={"tablas_omitidas": skipped}, **base_log)
        return {"id_ejecucion": exec_id, "fecha_inicio": start_ts.isoformat(), "tablas": tables,
                "total": len(tables), "invalidas": len(errors)}
    except Exception as e:
        log_event(layer="ORQUESTACION", event_type="FIN", status="ERROR", start_time=start_ts, end_time=now_ar(),
                  error_message=str(e), **base_log)
        raise


def finish_run():
    base_log = dict(execution_id=execution_id, process=PROCESS_NAME, run_id=run_id, trigger_type=trigger_type, process_date=process_date)
    child_events = (spark.read.format("delta").load(LOG_PATH)
                    .where((F.col("run_id_padre") == run_id) & (F.col("tipo_evento") == "FIN") & (F.col("capa").isin("BRONZE", "SILVER")))
                    .groupBy("capa", "estado").count().collect())
    summary = {f"{r['capa']}_{r['estado']}": r["count"] for r in child_events}
    has_errors = foreach_result != "Succeeded" or _to_long(invalid_count) or any(r["estado"] == "ERROR" for r in child_events)
    message = None
    if has_errors:
        message = f"Orquestacion con errores: ForEach={foreach_result}, tablas invalidas={invalid_count}, resumen={summary}"
    log_event(layer="ORQUESTACION", event_type="FIN", status="ERROR" if has_errors else "OK",
              start_time=start_time, end_time=now_ar(), error_message=message,
              error_code="ORQUESTACION" if has_errors else None,
              detail={"resumen": summary, "invalidas": _to_long(invalid_count)}, **base_log)
    refresh_sql_endpoint()
    if has_errors:
        raise RuntimeError(message)
    return {"estado": "OK", "resumen": summary}

# CELL
if action == "INICIO":
    output = start_run()
elif action == "FIN":
    output = finish_run()
else:
    raise ValueError(f"accion invalida: {action}")

# CELL
notebookutils.notebook.exit(json.dumps(output, ensure_ascii=False, default=str))
