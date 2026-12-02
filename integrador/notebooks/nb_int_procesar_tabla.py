# CELL
%%configure
{
    "environment": {
        "id": {"parameterName": "environment_id", "defaultValue": "{{id:Environment:env_int_medium}}"},
        "name": {"parameterName": "environment_name", "defaultValue": "env_int_medium"}
    }
}

# CELL
%run "/nb_int_utils"

# CELL PARAMETERS
table_config_json = ""
execution_id = ""
run_id = ""
parent_run_id = ""
process_date = ""
bronze_start_time = ""
trigger_type = "MANUAL"
has_data = "0"
copy_rows_read = "0"
copy_rows_written = "0"

# CELL
cfg = json.loads(table_config_json)
process = process_name(cfg)
schema = target_schema(cfg)
t_stg, t_bronze, t_silver = staging_table_name(cfg), bronze_table_name(cfg), silver_table_name(cfg)
staging_path = table_path(LH_BRONZE_ID, SCHEMA_STAGING, t_stg)
bronze_path = table_path(LH_BRONZE_ID, schema, t_bronze)
silver_path = table_path(LH_SILVER_ID, schema, t_silver)

AUDIT_BRONZE = ["_fecha_carga", "_run_id", "_id_ejecucion", "_fecha_proceso"]
AUDIT_SILVER = ["_hash_fila"] + AUDIT_BRONZE

log_base = dict(execution_id=execution_id, process=process, run_id=run_id, parent_run_id=parent_run_id,
                table_id=cfg["id_tabla"], trigger_type=trigger_type, process_date=process_date,
                source_system=source_system(cfg), source_table=source_table(cfg))
bronze_target = f"lh_bronze.{schema}.{t_bronze}"
silver_target = f"lh_silver.{schema}.{t_silver}"
result = {"estado": "OK"}
print(process, "|", bronze_target, "|", silver_target)

# CELL
# Columnas con caracteres que Delta no admite sin column mapping. Bronze conserva los nombres del origen (D12).
_DELTA_INVALID_CHARS = re.compile(r"[ ,;{}()\n\t=]")


def write_delta(df, path, mode, partition_by=None, **options):
    is_new = not DeltaTable.isDeltaTable(spark, path)
    use_column_mapping = is_new and any(_DELTA_INVALID_CHARS.search(c) for c in df.columns)
    if use_column_mapping:
        spark.conf.set("spark.databricks.delta.properties.defaults.columnMapping.mode", "name")
    try:
        w = df.write.format("delta").mode(mode)
        if partition_by and is_new:
            w = w.partitionBy(partition_by)
        for k, v in options.items():
            w = w.option(k, v)
        w.save(path)
    finally:
        if use_column_mapping:
            spark.conf.unset("spark.databricks.delta.properties.defaults.columnMapping.mode")


def last_operation_metrics(path):
    return DeltaTable.forPath(spark, path).history(1).collect()[0]["operationMetrics"] or {}

# CELL
# ---------- BRONZE: staging -> Bronze (append, espejo del origen) ----------
bronze_started_at = parse_datetime(bronze_start_time) or now_ar()
log_event(layer="BRONZE", event_type="INICIO", status="EN_PROCESO", target_table=bronze_target,
          start_time=bronze_started_at, **log_base)
try:
    # Archivos: si no hubo archivos nuevos el Copy no reescribe staging (quedaria el lote anterior).
    if is_file_source(cfg) and _to_long(copy_rows_written) == 0:
        df_stg, n_stg = None, 0
    else:
        df_stg = spark.read.format("delta").load(staging_path)
        n_stg = df_stg.count()
    if n_stg != _to_long(copy_rows_written):
        raise ValueError(f"Reconciliacion Bronze: el Copy informo {copy_rows_written} filas y staging tiene {n_stg}")
    # Marca de agua: maximo de la columna incremental del lote (se guarda recien con Silver OK).
    # Archivos: la marca es el limite de fecha de modificacion leido (D-1), haya o no archivos nuevos.
    incremental_col = (cfg.get("columna_incremental") or "").strip()
    watermark_to = None
    if is_file_incremental(cfg):
        watermark_to = cfg.get("hasta_exclusivo")
    elif incremental_col and n_stg > 0:
        actual_col = next((c for c in df_stg.columns if c.lower() == incremental_col.lower()), None)
        if actual_col is None:
            raise ValueError(f"La columna incremental '{incremental_col}' no existe en el origen. Columnas: {df_stg.columns}")
        watermark_to = watermark_to_text(df_stg.agg(F.max(F.col(f"`{actual_col}`"))).collect()[0][0])
    if n_stg > 0:
        df_bronze = (df_stg
                     .withColumn("_fecha_carga", F.lit(now_ar()))
                     .withColumn("_run_id", F.lit(run_id))
                     .withColumn("_id_ejecucion", F.lit(execution_id))
                     .withColumn("_fecha_proceso", F.lit(parse_process_date(process_date))))
        # Estandar Bronze: particionado por fecha de ingesta (_fecha_proceso); aplica al crear la tabla.
        write_delta(df_bronze, bronze_path, "append", partition_by="_fecha_proceso", mergeSchema="true")
        n_bronze = int(last_operation_metrics(bronze_path).get("numOutputRows", 0))
        if n_bronze != n_stg:
            raise ValueError(f"Reconciliacion Bronze: staging tiene {n_stg} filas y se agregaron {n_bronze}")
    read_info = {"modo_lectura": cfg.get("modo_lectura", "completa"),
                 "perfil_computo": cfg.get("perfil_computo"),
                 "environment_id": notebookutils.runtime.context.get("environmentId"),
                 # Vinculo corrida <-> sesion de Spark, para medir el uso de computo por tabla (nb_int_metricas_spark)
                 "spark_app_id": spark.sparkContext.applicationId,
                 "identidad": current_identity()}
    if incremental_col:
        read_info.update(marca_desde=cfg.get("marca_desde"), marca_hasta=watermark_to,
                         hasta_exclusivo=cfg.get("hasta_exclusivo"))
    if n_stg == 0:
        read_info["sin_datos"] = True
    log_event(layer="BRONZE", event_type="FIN", status="OK", target_table=bronze_target,
              start_time=bronze_started_at, end_time=now_ar(), rows_read=copy_rows_read,
              rows_inserted=n_stg, rows_written=n_stg,
              detail=read_info, **log_base)
except Exception as e:
    log_event(layer="BRONZE", event_type="FIN", status="ERROR", target_table=bronze_target,
              start_time=bronze_started_at, end_time=now_ar(), error_message=str(e), **log_base)
    raise

# CELL
# ---------- SILVER ----------
silver_started_at = now_ar()
log_event(layer="SILVER", event_type="INICIO", status="EN_PROCESO", target_table=silver_target,
          start_time=silver_started_at, **log_base)


def hash_columns(cols):
    parts = [F.coalesce(F.col(f"`{c}`").cast("string"), F.lit("\u0000")) for c in sorted(cols)]
    return F.md5(F.concat_ws("\u0001", *parts)) if parts else F.lit(None).cast("string")


try:
    metrics = {"registros_leidos": 0, "registros_insertados": 0, "registros_actualizados": 0, "registros_borrados": 0}
    detail = {}
    if n_stg == 0:
        # Sin datos nuevos: se registra FIN igual (B03). En carga full no se vacia Silver.
        detail["sin_datos"] = True
    else:
        df = (spark.read.format("delta").load(bronze_path)
              .where(F.col("_id_ejecucion") == execution_id).drop(*AUDIT_BRONZE))
        if is_file_source(cfg) and cfg.get("formato") == "JSON":
            n_bronze = df.count()
            df, json_info = flatten_json(df, json_unnest_paths(cfg))
            detail["aplanado_json"] = {**json_info, "filas_bronze": n_bronze}
        # Las claves se cargan con el nombre del origen; SQL Server no distingue mayusculas.
        source_names = {c.lower(): to_snake_case(c) for c in df.columns}
        keys = [source_names.get(c.strip().lower(), to_snake_case(c.strip()))
                for c in (cfg.get("campos_claves") or "").split(",") if c.strip()]
        tiebreak_source_col = (cfg.get("columna_desempate") or "").strip()
        tiebreak_col = source_names.get(tiebreak_source_col.lower(), to_snake_case(tiebreak_source_col)) if tiebreak_source_col else None
        df = columns_to_snake_case(df)  # D12: Bronze queda espejo; se normaliza en memoria
        metrics["registros_leidos"] = df.count()
        df = df.dropDuplicates()  # D07: duplicados exactos, sin columnas de auditoria
        batch_count = df.count()
        detail["duplicados_exactos_descartados"] = metrics["registros_leidos"] - batch_count

        missing = [c for c in keys + ([tiebreak_col] if tiebreak_col else []) if c not in df.columns]
        if missing:
            raise ValueError(f"Las columnas {missing} (clave o desempate) no existen en el origen. Columnas: {df.columns}")

        if cfg["tipo_carga"] == "merge" and tiebreak_col:
            # Misma clave con valores distintos: se conserva la version mas reciente segun la columna de desempate
            # (por ejemplo, un ticket reenviado en varios archivos). A igual valor desempata el archivo mas reciente y,
            # por ultimo, el hash de la fila: el resultado es deterministico, asi que si Spark recalcula (merge y
            # reconciliacion) obtiene siempre las mismas filas. No se usa localCheckpoint: guarda los bloques solo en
            # los executors y, si Spark libera uno en un lote grande, la carga falla ("Checkpoint block not found").
            from pyspark.sql.window import Window
            order_cols = [F.col(f"`{tiebreak_col}`").desc_nulls_last()]
            if "_archivo_origen" in df.columns:
                order_cols.append(F.col("_archivo_origen").desc_nulls_last())
            order_cols.append(hash_columns([c for c in df.columns if c not in keys]).desc())
            df = (df.withColumn("_n", F.row_number().over(Window.partitionBy(*keys).orderBy(*order_cols)))
                  .where("_n = 1").drop("_n"))
            tiebreak_count = df.count()
            detail["versiones_anteriores_descartadas"] = batch_count - tiebreak_count
            batch_count = tiebreak_count

        if cfg["tipo_carga"] == "merge":
            null_keys = df.where(" OR ".join(f"`{c}` IS NULL" for c in keys)).count()
            if null_keys:
                raise ValueError(f"{null_keys} filas con clave nula en {keys}")
            dup = df.groupBy(*keys).count().where("count > 1")
            n_dup = dup.count()
            if n_dup:
                examples = [r.asDict() for r in dup.limit(5).collect()]
                raise ValueError(f"D07: {n_dup} claves duplicadas con valores distintos. Ejemplos: {examples}")

        exists = DeltaTable.isDeltaTable(spark, silver_path)
        # Se consulta el log ahora (no lo que vio el orquestador al arrancar): otra corrida pudo crear Silver mientras
        # esta extraia el origen.
        has_data_now = cfg["id_tabla"] in last_successful_loads()
        if has_data_now and not exists:
            raise ValueError(f"D06: hay cargas OK registradas pero no existe la tabla Silver {silver_target}")
        if not has_data_now and exists:
            raise ValueError(f"D06: la tabla Silver {silver_target} existe pero no hay cargas OK registradas. Revisar antes de reprocesar")

        batch_cols = df.columns
        if exists:
            silver = spark.read.format("delta").load(silver_path)
            silver_cols = [c for c in silver.columns if c not in AUDIT_SILVER]
            bronze_only = sorted(set(batch_cols) - set(silver_cols))
            silver_only = sorted(set(silver_cols) - set(batch_cols))
            if silver_only:
                raise ValueError(f"D11: columnas que ya no vienen del origen {silver_only}")
            # Silver manda en los tipos: el lote se convierte y, si un valor no entra, la carga falla.
            df = convert_to_silver(df, silver.schema)
            if bronze_only:
                # D10: Silver manda; las columnas nuevas quedan en Bronze y se avisa
                log_event(layer="SILVER", event_type="AVISO", status="OK", target_table=silver_target,
                          detail={"columnas_solo_bronze": bronze_only}, **log_base)
                detail["columnas_solo_bronze"] = bronze_only
                df = df.drop(*bronze_only)
            batch_cols = silver_cols
        else:
            # Primera carga: se infieren los tipos y Silver se crea tipada. Lo dudoso queda como aviso.
            df, inferred_types, types_to_review = infer_types(
                df, keys, text_to_number=is_file_source(cfg) and cfg.get("formato") in ("CSV", "EXCEL"))
            if inferred_types:
                detail["tipos_inferidos"] = inferred_types
            if types_to_review:
                log_event(layer="SILVER", event_type="AVISO", status="OK", target_table=silver_target,
                          detail={"tipos_a_revisar": types_to_review}, **log_base)
                detail["tipos_a_revisar"] = types_to_review

        non_key_cols = [c for c in batch_cols if c not in keys]
        df_out = (df.select(*[F.col(f"`{c}`") for c in batch_cols])
                  .withColumn("_hash_fila", hash_columns(non_key_cols))
                  .withColumn("_fecha_carga", F.lit(now_ar()))
                  .withColumn("_run_id", F.lit(run_id))
                  .withColumn("_id_ejecucion", F.lit(execution_id))
                  .withColumn("_fecha_proceso", F.lit(parse_process_date(process_date))))
        all_cols = batch_cols + AUDIT_SILVER

        if not exists:
            df_out.write.format("delta").mode("errorifexists").save(silver_path)
            metrics["registros_insertados"] = batch_count
        elif cfg["tipo_carga"] == "merge":
            # D08: el hash trata los NULL como valor, asi que detecta cambios desde y hacia NULL
            (DeltaTable.forPath(spark, silver_path).alias("t")
             .merge(df_out.alias("s"), " AND ".join(f"t.`{c}` = s.`{c}`" for c in keys))
             .whenMatchedUpdate(condition="t._hash_fila <> s._hash_fila", set={c: f"s.{c}" for c in all_cols})
             .whenNotMatchedInsert(values={c: f"s.{c}" for c in all_cols})
             .execute())
            m = last_operation_metrics(silver_path)
            metrics["registros_insertados"] = int(m.get("numTargetRowsInserted", 0))
            metrics["registros_actualizados"] = int(m.get("numTargetRowsUpdated", 0))
        else:
            # D09: reemplazo atomico en un solo commit
            filter_expr = (cfg.get("filtro_destino") or "").strip()
            before_df = silver.where(filter_expr) if filter_expr else silver
            metrics["registros_borrados"] = before_df.count()
            # Caida de volumen: un origen que devuelve una fraccion de lo habitual (vista rota, filtro mal puesto, tabla a
            # medio cargar) reemplazaria Silver y la reconciliacion daria OK. Se frena antes de escribir.
            threshold = volume_drop_threshold(cfg)
            if threshold and metrics["registros_borrados"] and batch_count < metrics["registros_borrados"] * threshold / 100:
                raise ValueError(
                    f"CAIDA_VOLUMEN: el lote trae {batch_count} filas y {silver_target} tiene "
                    f"{metrics['registros_borrados']} ({100 * batch_count / metrics['registros_borrados']:.1f} %, minimo "
                    f"{threshold} %). Silver no se modifico. Si la baja es correcta, bajar o poner en 0 el umbral de caida "
                    "de volumen de la tabla en la app y volver a cargar")
            detail["control_volumen"] = {"filas_silver_antes": metrics["registros_borrados"], "umbral_pct": threshold}
            options = {"replaceWhere": filter_expr} if filter_expr else {}
            w = df_out.select(*all_cols).write.format("delta").mode("overwrite")
            for k, v in options.items():
                w = w.option(k, v)
            w.save(silver_path)
            metrics["registros_insertados"] = batch_count

        # Reconciliacion del lote contra Silver (tolerancia 0)
        silver_final = spark.read.format("delta").load(silver_path)
        if cfg["tipo_carga"] == "merge" or not exists:
            differences = df_out.select(*keys, "_hash_fila").join(silver_final.select(*keys, "_hash_fila"),
                                                                  on=keys + ["_hash_fila"], how="left_anti").count() if keys else 0
            if not keys:
                differences = batch_count - silver_final.where(F.col("_id_ejecucion") == execution_id).count()
        else:
            filter_expr = (cfg.get("filtro_destino") or "").strip()
            scope_df = silver_final.where(filter_expr) if filter_expr else silver_final
            h = hash_columns(batch_cols)
            a = df_out.select(h.alias("h")).groupBy("h").count()
            b = scope_df.select(h.alias("h")).groupBy("h").count()
            differences = a.exceptAll(b).count() + b.exceptAll(a).count()
        detail["reconciliacion"] = {"filas_lote": batch_count, "diferencias": differences}
        if differences:
            raise ValueError(f"Reconciliacion Silver: {differences} diferencias entre el lote y {silver_target}")

    metrics["registros_escritos"] = metrics["registros_insertados"] + metrics["registros_actualizados"]
    if incremental_col and watermark_to is not None:
        # Si la marca nueva fuera menor (datos corregidos hacia atras en el origen) se conserva la anterior.
        save_state(cfg["id_tabla"], incremental_col, cfg["tipo_incremental"],
                   max_watermark(cfg.get("marca_desde"), watermark_to, cfg["tipo_incremental"]), execution_id)
    detail.update({k: v for k, v in read_info.items() if k != "sin_datos"})
    log_event(layer="SILVER", event_type="FIN", status="OK", target_table=silver_target,
              start_time=silver_started_at, end_time=now_ar(), detail=detail or None,
              rows_read=metrics["registros_leidos"], rows_inserted=metrics["registros_insertados"],
              rows_updated=metrics["registros_actualizados"], rows_deleted=metrics["registros_borrados"],
              rows_written=metrics["registros_escritos"], **log_base)
    result.update(metrics)
except Exception as e:
    log_event(layer="SILVER", event_type="FIN", status="ERROR", target_table=silver_target,
              start_time=silver_started_at, end_time=now_ar(), error_message=str(e), **log_base)
    raise

# CELL
notebookutils.notebook.exit(json.dumps(result))
