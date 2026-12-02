# Pipeline integrador — Decisiones y contratos

> **Estado:** describe el contrato **vigente** del integrador. Decisiones D01–D15 del diseño inicial; D16 en adelante, posteriores (sección 11).
> **Relacionados:** [multiorigen.md](./multiorigen.md) (extractores, incremental, tipado, identidades, pruebas) y [app_integrador_diseno.md](./app_integrador_diseno.md) (app que administra la metadata).

Convenciones del documento:

- **Vigente**: lo que está implementado.
- **Reemplazada**: decisión que cambió; se conserva tachada o con la referencia a la que la reemplaza.
- **[A decidir]**: requiere una definición del equipo.

**Idioma:** las funciones, variables y parámetros de las notebooks están en inglés. Los contratos de datos siguen en español: columnas del log, claves de la metadata, claves del `detalle` y del JSON que se intercambia con los pipelines y la app. Los parámetros de los pipelines están en español.

---

## 1. Decisiones

| ID | Tema | Definición | Estado |
|---|---|---|---|
| D01 | Versión base de las notebooks | ~~Notebooks existentes del workspace como base~~. | **Reemplazada:** el integrador tiene notebooks propias (`nb_int_*`) con las funciones comunes en `nb_int_utils`, que incluye una sola función de nomenclatura con los ajustes de la sección 7 |
| D02 | Dónde se trabaja | Un workspace por ambiente (por ejemplo `WS-Integrador-DEV` y `WS-Integrador-PROD`), con los items del integrador en una carpeta propia (`carpeta` de `ambientes/<nombre>.json`, por ejemplo `Integrador`). | **Vigente** |
| D03 | Zona horaria | **UTC−3 (hora de Argentina)** para todas las fechas y horas: log, auditoría, `fecha_proceso` y horarios. En el pipeline, `convertFromUtc(..., 'Argentina Standard Time')`; en Spark, la sesión en UTC y la hora local calculada con la zona de `vl_int_config` (`now_ar()`); nunca `addHours(-3)`. `fecha_proceso` se calcula **una sola vez** en el orquestador y viaja como parámetro. | **Vigente** |
| D04 | `WITH (NOLOCK)` | Flag `usar_nolock` por tabla, `false` por defecto. Solo SQL Server. | **Vigente** |
| D05 | Tipos de carga | Solo `merge` y `full`. Cualquier otro valor invalida la tabla antes de copiar. Sin lógica de datos sensibles. | **Vigente** |
| D06 | `contiene_datos` | No se guarda en la metadata: se deriva del log (existe un `FIN OK` de SILVER sin `sin_datos`) y se contrasta con la existencia real de la tabla Silver. El control se hace **al escribir Silver**, no con lo que vio el orquestador al arrancar. | **Vigente** |
| D07 | Duplicados | Duplicado de clave con valores distintos: **error**, salvo que la tabla tenga columna de desempate (D21). Duplicado exacto: se elimina sin considerar las columnas de auditoría. Se lee solo el lote de la corrida (`_id_ejecucion`). | **Vigente** |
| D08 | Detección de cambios en el merge | Comparación null-safe. Se implementó con `_hash_fila` (MD5 de las columnas no clave, con los nulos como valor). | **Vigente** |
| D09 | Atomicidad de la carga full | Un solo commit Delta: `overwrite`, con `replaceWhere` si hay `filtro_destino`. Insert por nombre de columna. | **Vigente** |
| D10 | Esquema de Silver frente a Bronze | Silver manda. Las columnas nuevas no se agregan a Silver: quedan en Bronze y se registra un `AVISO` con `columnas_solo_bronze`. | **Vigente** |
| D11 | Columnas que desaparecen del origen o cambian de tipo | Columnas que dejan de venir: **error**. ~~Cambio de tipo: error~~. | **Parcialmente reemplazada:** el cambio de tipo lo resuelve el tipado de Silver (D19): el lote se convierte y la carga falla solo si un valor no entra |
| D12 | Nomenclatura y Bronze | **Bronze es espejo del origen**: conserva nombres, columnas y valores (con *column mapping* si hay caracteres especiales). La normalización a snake_case se aplica en memoria al pasar a Silver. | **Vigente** |
| D13 | Configuración por ambiente | Variable Library `vl_int_config` por workspace (sección 5). Los ids de workspace y lakehouses se resuelven en ejecución por nombre; los environments y extractores, por prefijo de nombre. | **Vigente** |
| D14 | Columnas de auditoría | `_fecha_carga`, `_run_id`, `_id_ejecucion`, `_fecha_proceso` (más `_hash_fila` en Silver y `_archivo_origen` en archivos). | **Vigente**; falta contrastar los nombres con el estándar de nomenclatura |
| D15 | Columnas que se leen del origen | Bases de datos: **siempre** `SELECT *`. Sin lista de campos públicos. | **Vigente** |

---

## 2. Contrato de metadata

La metadata la administra la app `app_int_integrador` (SQL Database replicada en OneLake). El integrador la lee por shortcuts en `lh_int_control.dbo` con `read_table_configs()`, `read_connections()` y `read_schedules()` de `nb_int_utils`, que devuelven las columnas con los nombres de este contrato (`id_tabla`, `id_conexion`, …). Detalle de las entidades y permisos en [app_integrador_diseno.md](./app_integrador_diseno.md).

| Entidad de la app | Shortcut en `lh_int_control.dbo` |
|---|---|
| `TablaIngesta` | `app_tabla_ingesta` |
| `OrigenBaseDatos` | `app_origen_base_datos` |
| `OrigenArchivo` | `app_origen_archivo` |
| `Conexion` | `app_conexion` |
| `Horario` | `app_horario` |
| `HabilitacionProd` | `app_habilitacion_prod` |
| `SistemaOrigen` | — (solo la usa la app) |
| `Ambiente` | — (solo la usan la app y `nb_int_identidad`, por parámetros) |

### 2.1 Tabla a ingestar (`TablaIngesta` + extensión)

**Clave única:** `clave = origen|nombre` (el destino). El orquestador rechaza además dos tablas activas con el mismo destino Silver.

| Campo | Tipo | Obligatorio | Valores / regla |
|---|---|---|---|
| `id` (`id_tabla`) | GUID | Sí | Identificador estable. Lo usan los horarios, la habilitación, el log y el estado. El integrador lo compara en minúsculas |
| `nombre` | string | Sí | Nombre de la tabla en Bronze y, por defecto, en Silver (se aplica snake_case). La app sugiere el de la tabla del origen |
| `origen` | string | Sí (la app y el integrador lo exigen) | Abreviatura del registro de orígenes (`SistemaOrigen`), en snake_case. Es el **esquema** en Bronze y Silver |
| `proyecto` | string | Sí | Agrupador para filtros (app y parámetro `proyecto` del orquestador). **No define el esquema** (D18) |
| `unidad_aplicativa` | string | No | Informativo. No forma parte del nombre de destino ni está en el formulario |
| `nombre_destino` | string | No | Nombre en Silver si difiere de `nombre` |
| `tipo_origen` | string | Sí | `SQLSERVER`, `POSTGRESQL`, `ADLS`, `AZBLOB`, `S3`, `SHAREPOINT` (implementados); `REST`, `SAPHANA`, `SAPBW` (no implementados: la tabla queda inválida) |
| `conector` | string | Sí | `nombre_conexion` de una conexión **activa** del ambiente y del mismo `tipo_origen` |
| `tipo_carga` | string | Sí | `merge` o `full` (D05) |
| `campos_claves` | string (CSV) | Sí si `merge` | Columnas que identifican la fila, con los nombres del origen. Una clave nula hace fallar la carga (D20) |
| `columna_desempate` | string | No | Solo `merge`. Ante claves repetidas con valores distintos se conserva la fila con el mayor valor (D21) |
| `filtro_destino` | string | No | Solo `full` por ventana: condición de `replaceWhere` en Silver, con nombres snake_case |
| `umbral_caida_volumen` | int 0–100 | No | Solo `full`: % mínimo de filas, respecto de las que hay en Silver (o en la ventana de `filtro_destino`), que debe traer el lote para reemplazar Silver. Vacío = 50; 0 = sin control (D26) |
| `columna_incremental`, `tipo_incremental`, `solape` | string / `fecha`·`numero` / int ≥ 0 | No | Marca de agua (multiorigen.md, sección 4). Requiere `merge`. En archivos, `columna_incremental = $modificacion_archivo` y tipo `fecha` |
| `perfil_computo` | string | Sí | `small`, `medium` (por defecto) o `large` → environment `env_int_<perfil>` |
| `activo_dev` | boolean | Sí | Si es `false`, el orquestador de DEV la ignora. En PROD manda `HabilitacionProd` |
| `owner_id` | string | Sí | `claims.sub` de quien la dio de alta (permisos de la app) |
| `creado_por`, `creado_en`, `modificado_por`, `modificado_en` | string / fecha | Sí | Auditoría de la app |

**Extensión de base de datos (`OrigenBaseDatos`, 1:1 por `tabla_id`):** `base`, `esquema`, `tabla` (sin el esquema), `filtro_origen` (`WHERE` fijo en términos del origen, se aplica siempre), `usar_nolock` (solo SQL Server).

**`filtro_origen`:** se concatena en el `WHERE` de la consulta al origen, así que tiene que ser una condición de solo lectura. La app (`problemaFiltroOrigen`) y el integrador (`source_filter_problem`) aplican la misma regla. Si no se cumple, el formulario no guarda y el integrador marca la tabla como inválida. Fuera de los literales entre comillas, rechaza:

- `;`, `--`, `/*` y `*/`;
- comillas o paréntesis sin cerrar, o de más (un `1=1) OR (1=1` saldría del paréntesis que lo envuelve);
- más de 2.000 caracteres;
- las palabras INSERT, UPDATE, DELETE, MERGE, DROP, ALTER, CREATE, TRUNCATE, EXEC, EXECUTE, GRANT, REVOKE, DENY, INTO, UNION, SHUTDOWN, BACKUP, RESTORE, DBCC, WAITFOR, OPENROWSET, OPENQUERY, OPENDATASOURCE, BULK, COPY, CALL, DECLARE y `xp_*`.

Se permiten subconsultas (`Id IN (SELECT …)`). Un valor entre comillas, como `Obs = 'DELETE'`, no molesta. Es una defensa en profundidad: la protección de fondo es que la conexión use un usuario de solo lectura.

**Extensión de archivos (`OrigenArchivo`, 1:1 por `tabla_id`):** `contenedor` (contenedor, bucket o sitio `sites/<nombre>`), `carpeta`, `patron_archivo`, `formato` (`JSON`, `CSV`, `PARQUET`, `EXCEL`), `delimitador`, `con_encabezado`, `hoja_excel`, `coleccion_json`.

**El destino no se guarda: se deriva** según el estándar por capas (D18):

| Capa | Tabla |
|---|---|
| Staging | `lh_bronze.stg.<origen>_<nombre>` |
| Bronze | `lh_bronze.<origen>.<nombre>`, particionada por `_fecha_proceso` |
| Silver | `lh_silver.<origen>.<nombre_destino o nombre>` |

Por ejemplo, la tabla `pedidos` del origen `erp` queda en `lh_bronze.erp.pedidos` y `lh_silver.erp.pedidos`, con staging `lh_bronze.stg.erp_pedidos`.

### 2.2 Validaciones al dar de alta o modificar

Las aplica la app al guardar (`validarTabla`) y el orquestador antes de copiar (`validate_table_config`). Una tabla inválida no se carga y queda en un AVISO `tablas_invalidas`.

1. Obligatorios: `id_tabla`, `nombre`, `proyecto`, `origen`, `tipo_origen`, `conector`, `tipo_carga`, `perfil_computo`. `origen` en snake_case.
2. `tipo_origen`, `tipo_carga`, `perfil_computo` y `tipo_incremental` toman un valor de la lista permitida; el tipo de origen tiene que estar implementado.
3. `conector` existe y está activo en el ambiente, y su tipo coincide con `tipo_origen`.
4. `merge` exige `campos_claves`; `columna_desempate` solo con `merge`.
5. `usar_nolock` solo con `SQLSERVER`.
6. Base de datos: `base`, `esquema` y `tabla` obligatorios; `filtro_origen` cumple la regla de 2.1.
7. Archivos: `contenedor` y `formato` obligatorios; `EXCEL` solo SharePoint y SharePoint solo `CSV`/`EXCEL`; en SharePoint el contenedor es `sites/<nombre>`; `delimitador` obligatorio en CSV; `coleccion_json` con rutas válidas (`rows, rows.Detalle`); incremental solo por archivos nuevos (`$modificacion_archivo`, tipo `fecha`).
8. Incremental: `tipo_incremental` obligatorio, `tipo_carga = merge`, `solape ≥ 0`.
9. Nombres que no se pueden convertir a snake_case (resultado vacío) se rechazan.
10. Orquestador: no puede haber dos tablas activas con el mismo destino Silver; tiene que existir el environment del perfil y el extractor del tipo; en SharePoint, la conexión tiene que tener Key Vault y los nombres de los tres secretos.
11. Lo que no se puede validar en el alta (que las columnas de clave, desempate o incremental existan en el origen) lo valida la notebook; si falla, la carga termina en `ERROR`.

### 2.3 `contiene_datos` (D06)

- No se guarda en la metadata. `last_successful_loads()` lo deriva del log: hay datos si existe un `FIN OK` de SILVER para ese `id_tabla` que no sea una carga sin datos (`detalle.sin_datos`).
- El orquestador lo pasa a la corrida (`contiene_datos` en el objeto `tabla`) para decidir la marca de agua. `nb_int_procesar_tabla` lo vuelve a calcular al escribir Silver y lo contrasta con la tabla real:
  - Con cargas OK y la tabla Silver inexistente: **error**. No se reinicializa en silencio.
  - Sin cargas OK y la tabla Silver existente: **error**. Evita pisar una tabla.

### 2.4 Casos por tipo de origen

| `tipo_origen` | Lectura | Estado |
|---|---|---|
| `SQLSERVER` | `SELECT * FROM [esquema].[tabla] [WITH (NOLOCK)] [WHERE (filtro_origen) AND marca de agua AND corte D-1]` | Probado |
| `POSTGRESQL` | Igual, con identificadores entre comillas dobles y `TIMESTAMP` / `INTERVAL` | Sin probar |
| `ADLS`, `AZBLOB`, `S3` | Objeto `lectura`: contenedor, carpeta y patrón con comodines, formato y ventana de fecha de modificación | AZBLOB probado; ADLS y S3 sin probar |
| `SHAREPOINT` | Objeto `lectura` + credenciales de Key Vault; notebook con Microsoft Graph | Probado |
| `SAPHANA` | [A decidir] `tabla` puede traer un path con `/` | No implementado |
| `SAPBW` | [A decidir] `tableName = esquema + tabla` sin separador | No implementado |
| `REST` | Extensión `OrigenRest` a definir | No implementado |

### 2.5 Horarios (`Horario`)

| Campo | Tipo | Regla |
|---|---|---|
| `tabla_id` | GUID | FK a la tabla |
| `ambiente` | `DEV` / `PROD` | La app solo permite crear horarios de **PROD** (en DEV las cargas son manuales) |
| `hora_minuto` | `HH:mm` | Hora de Argentina (D03) |
| `activo` | boolean | |
| `clave` | string | `tabla_id\|ambiente\|hora_minuto`, única |

El orquestador programado procesa las tablas con horario entre `hora_desde` y `hora_hasta` (la hora del disparo). La programación del orquestador de PROD la mantiene la app (`sincronizarProgramacion`), a nombre del service principal (multiorigen.md, sección 14.1).

### 2.6 Conexiones (`Conexion`)

| Campo | Tipo | Regla |
|---|---|---|
| `nombre_conexion` | string | **Es el mismo en todos los ambientes** (por ejemplo `DW-ORIGEN`). Es lo que referencia `conector` |
| `ambiente` | `DEV` / `PROD` | Una fila por nombre y ambiente (`clave = nombre_conexion\|ambiente`) |
| `id_conexion_fabric` | GUID | Opcional. ID de la conexión de Fabric **en ese ambiente**; vacío en los orígenes que se leen con notebook (`SHAREPOINT`) |
| `tipo_origen` | string | Valida la compatibilidad con la tabla |
| `kv_url`, `secreto_client_id`, `secreto_client_secret`, `secreto_tenant` | string | Solo orígenes con notebook: URL de Key Vault y **nombres** de los secretos, nunca los valores |
| `descripcion`, `activo` | string / boolean | Solo se usan las conexiones activas |

### 2.7 Habilitación en PROD y orígenes

- **`HabilitacionProd`** (`tabla_id` único, `activo`, `habilitado_por`, `habilitado_en`, `comentario`): el integrador de PROD procesa solo las tablas con una fila activa. La gestionan los administradores.
- **`SistemaOrigen`** (`abreviatura` única en snake_case, `nombre`, `descripcion`, `activo`): registro de abreviaturas del estándar. Lo usa la app para elegir `origen`; el integrador solo valida el formato.

---

## 3. Contrato de log (`lh_int_control.dbo.t_int_log_eventos`)

### 3.1 Reglas

1. **Un `id_ejecucion` por tabla y corrida.** Lo genera `pl_int_procesar_tabla` una vez y lo comparten los eventos de BRONZE y SILVER de esa tabla. El orquestador genera el suyo una vez y lo reutiliza en su INICIO y su FIN.
2. **Todo `INICIO` tiene exactamente un `FIN`** con el mismo `id_ejecucion` y la misma `capa`, también en errores, corridas sin datos y fallas del extractor (`nb_int_log_error`).
3. **Responsables:** `nb_int_orquestacion` registra ORQUESTACION; `nb_int_procesar_tabla` registra BRONZE y SILVER (o `nb_int_log_error` si falla el extractor); `nb_int_mantenimiento`, `nb_int_metricas_spark` y `nb_int_identidad` registran MANTENIMIENTO. Los pipelines no escriben el log.
4. **Los estados son exactamente `EN_PROCESO`, `OK` y `ERROR`.**
5. **Si falla el registro del log, falla la ejecución.** No se pierde trazabilidad en silencio. Única excepción: el refresco del SQL endpoint al cerrar, que es *best effort*.

### 3.2 Campos

| Campo | Tipo | Regla |
|---|---|---|
| `id_evento` | string (GUID) | Único por fila |
| `id_ejecucion` | string (GUID) | Ver regla 1 |
| `id_tabla` | string (GUID) | NULL en ORQUESTACION y MANTENIMIENTO |
| `run_id` | string | RunId del pipeline que registra (en el orquestador, el de `pl_int_orquestador`) |
| `run_id_padre` | string | RunId del orquestador; NULL si no hay padre |
| `proceso` | string | `<origen>_<nombre>`; `pl_int_orquestador`, `nb_int_mantenimiento`, `nb_int_metricas_spark` o `nb_int_identidad` |
| `capa` | string | `ORQUESTACION`, `BRONZE`, `SILVER`, `GOLD`, `MANTENIMIENTO` |
| `tipo_evento` | string | `INICIO`, `FIN`, `AVISO` |
| `estado` | string | `INICIO` → `EN_PROCESO`; `FIN` → `OK` o `ERROR`; `AVISO` → `OK` |
| `trigger_type` | string | `SCHEDULED`, `MANUAL` (admite `EVENT`, `DEPENDENCY`). Todo disparo del orquestador que no sea manual se registra como `SCHEDULED` |
| `ambiente` | string | `vl_int_config.ambiente` |
| `sistema_origen` | string | `<tipo_origen>_<base>` (bases de datos) o `<tipo_origen>_<contenedor>` (archivos) |
| `tabla_origen` | string | `esquema.tabla` o `carpeta/patrón` |
| `tabla_destino` | string | `lakehouse.esquema.tabla` en Bronze y Silver |
| `fecha_proceso` | date | Fecha de negocio, calculada una vez (D03) |
| `fecha_inicio`, `fecha_fin` | timestamp (UTC−3, sin zona) | `fecha_fin` es NULL en los `INICIO` |
| `registros_leidos` | long | BRONZE: filas que informa el extractor. SILVER: filas del lote leídas de Bronze |
| `registros_insertados`, `registros_actualizados`, `registros_borrados` | long | Borrados: filas reemplazadas en una carga full |
| `registros_escritos` | long | BRONZE: filas agregadas. SILVER: insertados + actualizados |
| `codigo_error` | string | Código explícito (`ORQUESTACION`, `MANTENIMIENTO`) o categoría derivada del mensaje: `CAIDA_VOLUMEN`, `TIMEOUT`, `DATOS`, `SCHEMA_MISMATCH`, `PERMISOS`, `CONN_ERROR`, `OTRO` |
| `mensaje_error` | string | Hasta 4000 caracteres, **resumido**: sin las líneas del stack de Java y con la causa raíz primero («Causa raiz: …»). Sin secretos |
| `detalle` | string (JSON) | Ver 3.4 |
| `registrado_en` | timestamp (UTC−3) | Momento de escritura |

### 3.3 Corrida sin datos

Se registra `FIN OK` con los contadores en 0 y `detalle.sin_datos = true` en BRONZE y SILVER. En una carga full no se vacía Silver. Una carga sin datos no cuenta como «la tabla tiene datos» (D06).

### 3.4 Claves de `detalle`

| Evento | Claves |
|---|---|
| ORQUESTACION INICIO | `filtros`: `proyecto`, `base`, `id_tablas`, `hora_desde`, `hora_hasta`, `trigger_origen` (el `TriggerType` crudo de Fabric); `identidad` |
| ORQUESTACION AVISO | `tablas_invalidas` (`id_tabla` → lista de errores) o `tablas_omitidas` (`id_tabla` → motivo: otra orquestación en curso la está cargando) |
| ORQUESTACION FIN | `resumen` (cantidad de FIN por `CAPA_ESTADO`, por ejemplo `SILVER_OK`), `invalidas` |
| BRONZE FIN OK | `modo_lectura` (`completa`/`incremental`), `perfil_computo`, `environment_id`, `spark_app_id`, `identidad`; si es incremental: `marca_desde`, `marca_hasta`, `hasta_exclusivo`; `sin_datos` |
| SILVER AVISO | `columnas_solo_bronze` (D10) o `tipos_a_revisar` (lista de `columna`, `tipo`, `motivo`) |
| SILVER FIN OK | Las de BRONZE (salvo `sin_datos`) más `reconciliacion` (`filas_lote`, `diferencias`), `duplicados_exactos_descartados`, `versiones_anteriores_descartadas` (desempate), `columnas_solo_bronze`, `tipos_inferidos` (columna → `tipo` y `formatos`), `tipos_a_revisar`, `aplanado_json` (`rutas`, `filas_sin_elementos`, `filas_bronze`) o `sin_datos` |
| MANTENIMIENTO INICIO / FIN (`nb_int_mantenimiento`) | INICIO: `dias_retencion_bronze`, `limite`, `simular`, `identidad`. FIN: `simular`, `filas_bronze_a_borrar`, `marcas_huerfanas`, `tablas`, `errores`. AVISO si el control de identidad encuentra programaciones de otro dueño (multiorigen.md, sección 14.1) |
| MANTENIMIENTO (`nb_int_metricas_spark`) | INICIO: `dias`, `corridas_regla`, `min_corridas`. FIN: `medidas`, `sin_medir`, `errores`, `acciones`. Si falla, el mantenimiento deja un AVISO con `aviso` |
| MANTENIMIENTO (`nb_int_identidad`) | Resultado de Verificar, Aplicar o Programar: rol, conexiones, pipelines republicados, programaciones de otro dueño y avisos |

---

## 4. Contrato pipeline ↔ notebook

### 4.1 Pipelines (parámetros en español)

| Pipeline | Parámetros |
|---|---|
| `pl_int_orquestador` | `proyecto`, `base`, `id_tablas` (lista separada por comas), `ventana_minutos` (manual: si es > 0 filtra por horario) |
| `pl_int_procesar_tabla` | `tabla` (objeto), `run_id_padre`, `fecha_proceso`, `trigger_type` |
| `pl_int_ext_<tipo>` | `tabla` (objeto). Devuelve `filas_leidas` y `filas_escritas` en `pipelineReturnValue` |
| `pl_int_mantenimiento` | Envuelve `nb_int_mantenimiento` para que la programación corra con el service principal |
| `pl_int_identidad` | Envuelve `nb_int_identidad` (modos `verificar`, `aplicar`, `programar`) |

**Objeto `tabla`** (lo arma `nb_int_orquestacion`): `id_tabla`, `proceso`, `tipo_origen`, `id_conexion`, `base`, `perfil_computo`, `env_id`, `env_name`, `id_extractor`, `query` (bases de datos), `lectura` (archivos), `lh_bronze_id`, `schema_staging`, `tabla_staging`, `contiene_datos` y `cfg_json` (configuración completa con `modo_lectura`, `marca_desde` y `hasta_exclusivo`).

**Objeto `lectura`:** `contenedor`, `carpeta`, `patron_archivo`, `formato`, `delimitador`, `con_encabezado`, `hoja_excel`, `modificado_desde`, `modificado_hasta` (UTC), `traductor` (translator del Copy) y, en SharePoint, `credenciales` (`kv_url` y los nombres de los secretos).

### 4.2 Notebooks (parámetros en inglés)

| Notebook | Parámetros |
|---|---|
| `nb_int_orquestacion` | `action` (`INICIO`/`FIN`), `run_id`, `trigger_type`, `process_date`, `project`, `database`, `table_ids`, `time_from`, `time_to`, `raw_trigger_type`; solo FIN: `execution_id`, `start_time`, `invalid_count`, `foreach_result` |
| `nb_int_procesar_tabla` | `table_config_json` (`cfg_json`), `execution_id`, `run_id`, `parent_run_id`, `process_date`, `bronze_start_time`, `trigger_type`, `has_data`, `copy_rows_read`, `copy_rows_written`; en el `%%configure`: `environment_id`, `environment_name` |
| `nb_int_log_error` | `table_config_json`, `execution_id`, `run_id`, `parent_run_id`, `process_date`, `start_time`, `trigger_type`, `layer`, `error_message`, `error_code` |
| `nb_int_ext_sharepoint` | `table_json` (el objeto `tabla`) |
| `nb_int_mantenimiento` | `bronze_retention_days` (7), `dry_run` (0), `run_id`, `trigger_type` (vacío = se detecta) |
| `nb_int_metricas_spark` | `days` (3), `rule_runs` (5), `min_runs` (3), `run_id`, `trigger_type` |

- `has_data` se sigue pasando, pero `nb_int_procesar_tabla` decide D06 con el log al escribir Silver.
- **Las notebooks no reciben IDs de workspace ni de lakehouse**: los resuelven desde la configuración del ambiente (sección 5).
- Lectura de Bronze por `_id_ejecucion`.

### 4.3 Salida y errores

- **`nb_int_procesar_tabla` termina bien:** registra `FIN OK` y sale con `notebookutils.notebook.exit(json)`:
  ```json
  {"estado": "OK", "registros_leidos": 0, "registros_insertados": 0, "registros_actualizados": 0, "registros_borrados": 0, "registros_escritos": 0}
  ```
- **`nb_int_orquestacion` INICIO** devuelve `id_ejecucion`, `fecha_inicio`, `tablas` (lista de objetos `tabla`), `total` e `invalidas`.
- **`nb_int_ext_sharepoint`** devuelve `filas_leidas`, `filas_escritas` y `archivos`.
- **Si falla:** registra `FIN ERROR` y **relanza la excepción**, para que la actividad quede en `Failed`. Nunca sale con `exit` ante un error.
- **Si falla el extractor:** `pl_int_procesar_tabla` llama a `nb_int_log_error` (INICIO + FIN ERROR de BRONZE con el mensaje del origen) y termina en `Failed` (`CARGA_BRONZE`).
- **Orquestación con errores** (ForEach fallido, tablas inválidas o algún FIN ERROR): `FIN ERROR` con código `ORQUESTACION` y el pipeline termina en `Failed`. Las tablas omitidas por carga en curso **no** cuentan como error.

---

## 5. Configuración por ambiente

`vl_int_config` (Variable Library, D13) con un value set por ambiente:

| Variable | Uso |
|---|---|
| `ambiente` | `DEV` o `PROD` (value set `PROD`) |
| `zona_horaria` | Zona de Argentina para `now_ar()` |
| `schema_staging` | Esquema de staging en `lh_bronze` (`stg`) |
| `lh_control`, `lh_bronze`, `lh_silver` | **Nombres** de los lakehouses; los ids se resuelven en ejecución |

El workspace se toma del contexto de ejecución (`currentWorkspaceId`). Los environments (`env_int_<perfil>`) y los extractores (`pl_int_ext_<tipo>`) se buscan por nombre con la API de Fabric. Las notificaciones de fallo quedan fuera del orquestador: el pipeline termina en `Failed` y la alerta va por otra vía (si se usa un Logic App, su URL firmada no se deja escrita en la definición).

---

## 6. Instalación por empresa

El integrador es un producto que se instala por empresa y por workspace. Nada del código tiene IDs fijos.

**Scripts del integrador** (`integrador/`): cada ambiente tiene un archivo `ambientes/<nombre>.json` (copia de `ambientes/ejemplo.json`), que se elige con `INT_AMBIENTE=<nombre>`. Solo guarda nombres e IDs, nunca secretos:

| Clave | Uso |
|---|---|
| `workspace_id`, `tenant_id` | Workspace donde se instala y tenant |
| `carpeta` | Carpeta del workspace para los items del integrador (por ejemplo `Integrador`) |
| `conexion_notebook`, `conexion_pipelines` | Conexiones con identidad del workspace para las notebooks y para `InvokePipeline` (por ejemplo `int_notebook_wi`, `int_pipelines_wi`; multiorigen.md, sección 14) |
| `service_principal_kv` | `<vault>:<secreto_client_id>:<secreto_client_secret>` del service principal que publica los pipelines (por ejemplo `mi-kv:sp-integrador-client-id:sp-integrador-secret`) |

- `deploy.py` publica las notebooks (resuelve por nombre los ids que dependen del workspace) y `build_pipelines.py` genera y publica los pipelines como el service principal. `fab.py` tiene las funciones comunes de la API de Fabric.
- En cada workspace hacen falta `lh_int_control` (con sus shortcuts `app_*`), `lh_bronze`, `lh_silver`, `vl_int_config`, los environments `env_int_<perfil>`, las conexiones con WI y las de los orígenes.

**App:** una instalación de la app por empresa, configurada en el `.env` de Rayfin (detalle en [app_integrador_diseno.md](./app_integrador_diseno.md), sección 9.1, y en el README de la app): `INT_ADMIN_EMAILS`, `INT_LOG_DEV_*` e `INT_LOG_PROD_*` (log de cada ambiente) e `INT_APP_URL`. Los workspaces de DEV y PROD se cargan desde la app, en **Ambientes**.

---

## 7. Funciones de nomenclatura

Funciones: `camel_to_snake`, `NAME_OVERRIDES`, `to_snake_case` y `columns_to_snake_case`. Son Python y PySpark estándar. Están en `nb_int_utils` con los ajustes de 7.3, y la app tiene una copia de la regla (`camelToSnake` en `src/lib/reglas.ts` y en las funciones).

### 7.1 Dónde se aplican (según D12)

| Punto | Aplicación |
|---|---|
| Esquema de Bronze y Silver | `to_snake_case(origen)` |
| Nombre de la tabla | Bronze: `to_snake_case(nombre)`; Silver: `to_snake_case(nombre_destino)` o `to_snake_case(nombre)`; staging: `to_snake_case(<origen>_<nombre>)` |
| DataFrame leído de Bronze | `columns_to_snake_case(df)` **en memoria**, antes de comparar con Silver |
| Claves del merge y desempate | Nombre del origen (sin distinguir mayúsculas) → snake_case |
| `filtro_destino` | Se escribe en la metadata **directamente con los nombres snake_case** de Silver |
| Bronze | **No se aplica.** Bronze queda espejo del origen |

### 7.2 Comportamiento probado

| Entrada | Salida |
|---|---|
| `CustomerID` | `customer_id` |
| `IDCliente` | `id_cliente` |
| `H21xDia` | `h21_x_dia` |
| `Nro. Factura` | `nro_factura` |
| `Precio (ARS)` | `precio_ars` |
| `Año` | `ano` (sin el ajuste 1 daba `a_o`) |
| `Descripción` | `descripcion` (sin el ajuste 1 daba `descripci_n`) |
| `Ñandú` | `nandu` (sin el ajuste 1 daba `and`) |
| `###` | error explícito (sin el ajuste 2 daba vacío) |

### 7.3 Ajustes (aplicados en `nb_int_utils`)

1. **Acentos y ñ:** se quitan los diacríticos antes de la regex (`unicodedata.normalize('NFKD', s)`).
2. **Resultado vacío:** error explícito que pide un override en `NAME_OVERRIDES`.
3. **Ubicación:** `nb_int_utils`, incluida con `%run` y versionada en Git.
4. **Colisiones:** de columnas, error en `columns_to_snake_case`; entre tablas, clave única `origen|nombre` en la app y control de destino Silver repetido en el orquestador.

---

## 8. Renombrar un workspace (referencia)

Al renombrar un workspace, **su ID no cambia**. Todo lo que lo referencia por ID sigue funcionando; lo que lo referencia **por nombre** se rompe.

| Elemento | ¿Se ve afectado? |
|---|---|
| Pipelines e invocaciones de notebooks o pipelines por ID | No |
| Conexión a Git y asignación al Deployment Pipeline | No (usan el ID) |
| Shortcuts de OneLake | No (usan IDs) |
| URLs del portal | No (usan IDs) |
| Variable Library (D13), si guarda IDs | No |
| Rutas `abfss://<nombre-workspace>@onelake...` en notebooks | **Sí** |
| Llamadas por nombre en notebooks (`notebookutils`, `sempy` / Semantic Link, `fabric.resolve_workspace_id("...")`) | **Sí** |
| Endpoint XMLA de los modelos semánticos (`powerbi://api.powerbi.com/v1.0/myorg/<nombre>`): Tabular Editor, ALM Toolkit, Excel, scripts | **Sí** |
| Scripts o automatizaciones externas (REST API, PowerShell, Power Automate) que buscan el workspace por nombre | **Sí** |
| Parámetros de texto con el nombre del workspace (por ejemplo, en mensajes de alertas) | No se rompen, pero quedan desactualizados |
| Valores de texto guardados en tablas o en el log | No se rompen, pero quedan desactualizados |

**Cómo hacerlo:**

1. Hacerlo **antes** de empezar a desarrollar en el workspace.
2. Avisar a quienes usen el endpoint XMLA o tengan scripts propios.
3. Las notebooks no deben referenciar workspaces por nombre (D13), así un rename no tiene impacto. Los IDs fijos sobreviven al rename, pero no a la promoción entre ambientes: también se evitan (D13).

---

## 9. Implementación

Todos los items del integrador están en la carpeta del integrador del workspace; no modifica items ajenos.

### 9.1 Items

Los nombres conservan el prefijo del integrador como excepción al estándar (`nb_int_*`, `pl_int_*`, `pl_int_ext_<tipo>`, `env_int_<perfil>`, `lh_int_control`, `vl_int_config`).

| Item | Tipo | Función |
|---|---|---|
| `lh_int_control` | Lakehouse (con esquemas) | Shortcuts `app_*` a la configuración de la app y tablas del integrador: `t_int_log_eventos`, `t_int_estado_tabla` (marca de agua), `t_int_metricas_spark` y `t_int_perfil_sugerido` |
| `vl_int_config` | Variable Library | Sección 5 |
| `nb_int_utils` | Notebook | Configuración, nomenclatura, tipado y aplanado JSON, validación de metadata, `log_event`, lectura de configuración, marca de agua y consultas a la API de Fabric |
| `nb_int_setup_control` | Notebook | Crea o completa `t_int_log_eventos` y verifica los shortcuts |
| `nb_int_orquestacion` | Notebook | `INICIO`: lee y valida la metadata, omite las tablas en curso y arma la lista. `FIN`: cierra con un resumen y refresca el SQL endpoint |
| `nb_int_procesar_tabla` | Notebook | Staging → Bronze → Silver de una tabla, con log, reconciliación y marca de agua |
| `nb_int_ext_sharepoint` | Notebook | Extractor de SharePoint (Graph + Key Vault) |
| `nb_int_log_error` | Notebook | Registra el error cuando falla el extractor |
| `nb_int_mantenimiento` | Notebook | Retención de Bronze, `OPTIMIZE`/`VACUUM`, marcas huérfanas y control de identidad; llama a `nb_int_metricas_spark` |
| `nb_int_metricas_spark` | Notebook | Uso de Spark por corrida y perfil sugerido |
| `nb_int_identidad` | Notebook | Verifica y aplica el service principal de ejecución y programa el orquestador (multiorigen.md, sección 14.1) |
| `nb_int_alta` | Notebook | Retirada: falla con un mensaje que indica usar la app |
| `pl_int_orquestador` | Pipeline | Inicio, `ForEach` (8 en paralelo) sobre `pl_int_procesar_tabla` y fin. Sin notificaciones: termina en `Failed` ante cualquier error |
| `pl_int_procesar_tabla` | Pipeline | Invoca el extractor y después `nb_int_procesar_tabla`; si el extractor falla, `nb_int_log_error` |
| `pl_int_ext_sqlserver`, `_postgresql`, `_adls`, `_azblob`, `_s3`, `_sharepoint` | Pipelines | Extractores ([multiorigen.md](./multiorigen.md), sección 2) |
| `pl_int_mantenimiento` | Pipeline | Ejecuta `nb_int_mantenimiento`. Programado a las 00:00 a nombre del service principal |
| `pl_int_identidad` | Pipeline | Ejecuta `nb_int_identidad`; lo lanza la app |
| `env_int_small`, `env_int_medium`, `env_int_large` | Environments | Perfil de cómputo de cada tabla |

Las notebooks se publican con `integrador/deploy.py` y los pipelines se generan con `integrador/build_pipelines.py`.

### 9.2 Decisiones de implementación

1. **Bronze en Delta tables, sin archivos.** El extractor reescribe `lh_bronze.stg.<origen>_<nombre>`. La notebook agrega esos datos a `lh_bronze.<origen>.<nombre>` (particionada por `_fecha_proceso`) con `mergeSchema`, para que las columnas nuevas del origen no frenen la carga. Bronze conserva los nombres del origen (column mapping si hay caracteres especiales) y suma las columnas de auditoría.
2. **Silver** queda en `lh_silver.<origen>.<nombre>` (o `nombre_destino`), sin prefijos, con nombres en snake_case, tipos inferidos en la primera carga (D19) y las columnas de auditoría más `_hash_fila`.
3. **La notebook es dueña de los eventos BRONZE y SILVER.** El pipeline no llama a una notebook para registrar cada evento, lo que evita una sesión de Spark por evento.
4. **`contiene_datos` sale del log** (D06).
5. **Lectura de Bronze por `_id_ejecucion`**, no por fecha.
6. **Tolerancia 0:** los Copy no truncan datos (`allowDataTruncation = false`); staging tiene que coincidir con lo que informa el extractor y Bronze con staging; después de escribir Silver se reconcilia el lote (merge: clave + hash; full: multiconjunto de hashes).
7. **Corrida full sin datos:** no vacía Silver (3.3).
8. **`trigger_type`** se deriva de `pipeline().TriggerType`. **`fecha_proceso`** se calcula una sola vez en el orquestador, con la hora de disparo en Argentina.
9. **Alcance:** extractores para seis tipos de origen ([multiorigen.md](./multiorigen.md), sección 0). Gold todavía no está integrado.
10. Las referencias a notebooks y pipelines del mismo workspace van por ID (el Deployment Pipeline las reasigna); los extractores y environments se resuelven por nombre; los lakehouses, por nombre en ejecución.

---

## 10. Configuración administrada por la app

La configuración **la administra la app `app_int_integrador`** (Fabric App). Diseño en [app_integrador_diseno.md](./app_integrador_diseno.md).

| Aspecto | Cómo funciona |
|---|---|
| Tablas, conexiones y horarios | Tablas de la SQL Database de la app, leídas por los shortcuts de la sección 2 |
| Activación | `activo_dev` en la tabla; en PROD, una fila activa en `HabilitacionProd` (solo administradores) |
| Conexiones | Una conexión por nombre **y ambiente**; el integrador toma la del ambiente de `vl_int_config` |
| Horarios | Por ambiente; la app solo crea horarios de PROD |
| Alta por notebook (`nb_int_alta`) | Retirada |

**Notas:**

- La réplica de la SQL Database en OneLake tardó menos de 3 minutos en reflejar los cambios en las pruebas.
- Al cerrar cada corrida, `nb_int_orquestacion` sincroniza el SQL endpoint de `lh_int_control` (`refresh_sql_endpoint()`), para que la app vea el log al instante.

---

## 11. Decisiones posteriores

| ID | Tema | Decisión | Estado |
|---|---|---|---|
| D16 | Retención de Bronze | **7 días** por `_fecha_proceso`, conservando siempre la última carga; limpieza diaria (`DELETE` + `OPTIMIZE` + `VACUUM`). Más allá de esa ventana, Silver solo se reconstruye volviendo al origen | **Vigente** |
| D17 | ~~Proyecto = esquema de destino~~ | **Reemplazada por D18** | Reemplazada |
| D18 | Destino según el estándar por capas | `lh_bronze.<origen>.<tabla>` (particionada por `_fecha_proceso`) y `lh_silver.<origen>.<tabla>`, sin prefijo `t_`; `<origen>` del registro de orígenes de la app (solo admins), por tabla y no por conexión; proyecto solo agrupador; clave `origen\|nombre` | **Vigente** |
| D19 | Tipado de Silver | Primera carga: inferencia y Silver tipada (avisos `tipos_a_revisar`). Siguientes: el lote se convierte a los tipos de Silver y la carga **falla** si un valor no entra. Reemplaza el error de D11 por cambio de tipo. Fechas anteriores a 1900 admitidas | **Vigente** |
| D20 | Claves nulas | La carga falla | **Vigente** |
| D21 | Desempate | `columna_desempate` (solo merge): ante claves repetidas con valores distintos se conserva el mayor valor; a igual valor, el archivo más reciente | **Vigente** |
| D22 | Aplanado de JSON | Genérico, por tabla (`coleccion_json`), al pasar a Silver | **Vigente** |
| D23 | Idioma del código | Identificadores y parámetros de notebooks en inglés; contratos de datos y parámetros de pipelines en español | **Vigente** |
| D24 | SharePoint | Notebook con Microsoft Graph y service principal en Key Vault (el conector de Fabric exige certificado o identidad del workspace) | **Vigente** |
| D25 | Cargas superpuestas | Se omiten las tablas que otra orquestación en curso está cargando (AVISO `tablas_omitidas`, no es error); D06 se controla al escribir Silver | **Vigente** |
| D26 | Caída de volumen en cargas full | Si el lote trae menos del `umbral_caida_volumen` % (50 por defecto) de las filas que reemplaza, la carga falla con `CAIDA_VOLUMEN` **antes de escribir Silver** (Bronze queda con el lote). Evita que una vista rota o un filtro mal puesto vacíe Silver con la reconciliación en OK. Con 0 no se controla; si Silver está vacía, tampoco. El conteo y el umbral quedan en `detalle.control_volumen` | **Vigente** |
| — | Extracción incremental | Marca de agua y solape: [multiorigen.md](./multiorigen.md), sección 4 | **Vigente** |
| — | Multi-origen | Diseño y estado en [multiorigen.md](./multiorigen.md) | **Vigente** |
| — | Identidades de ejecución | Pipelines y programaciones del service principal; notebooks con la identidad del workspace: [multiorigen.md](./multiorigen.md), sección 14 | **Vigente** |
