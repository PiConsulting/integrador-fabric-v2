# CELL
%run "/nb_int_utils"

# CELL
# Crea el log del integrador en lh_int_control si no existe. Es idempotente.
# La configuración (tablas, conexiones, horarios, habilitación PROD) la administra la app
# app_int_integrador y se lee por los shortcuts app_* de lh_int_control.
if DeltaTable.isDeltaTable(spark, LOG_PATH):
    current = {f.name for f in spark.read.format("delta").load(LOG_PATH).schema.fields}
    new_columns = [f for f in SCHEMA_LOG.fields if f.name not in current]
    if new_columns:
        spark.sql(f"ALTER TABLE delta.`{LOG_PATH}` ADD COLUMNS ({', '.join(f'{f.name} {f.dataType.simpleString()}' for f in new_columns)})")
        print("Columnas agregadas al log:", [f.name for f in new_columns])
    else:
        print("Ya existe: t_int_log_eventos")
else:
    DeltaTable.createIfNotExists(spark).location(LOG_PATH).addColumns(SCHEMA_LOG).execute()
    print("Creada: t_int_log_eventos")

# CELL
for name, path in [("app_tabla_ingesta", APP_TABLES_PATH), ("app_conexion", APP_CONNECTIONS_PATH),
                   ("app_horario", APP_SCHEDULES_PATH), ("app_habilitacion_prod", APP_PROD_ENABLEMENT_PATH),
                   ("app_origen_base_datos", APP_DB_SOURCE_PATH)]:
    status = "OK" if DeltaTable.isDeltaTable(spark, path) else "FALTA el shortcut"
    print(f"{name}: {status}")
print("t_int_log_eventos:", spark.read.format("delta").load(LOG_PATH).count(), "eventos")
