# Integrador multi-origen — Diseño y resultados

> **Estado:** implementado y probado en DEV para SQL Server, Azure Blob Storage y SharePoint. PostgreSQL, ADLS y S3 están armados sin probar; REST, pendiente.
> **Origen del documento:** propuesta para pasar de un solo tipo de origen (`SQLSERVER`) a varios tipos, conexiones y tablas. Las secciones conservan su número (el código las referencia) y cada una indica qué está implementado.
> **Relacionados:** contratos de metadata y log en [contratos_integrador.md](./contratos_integrador.md); app en [app_integrador_diseno.md](./app_integrador_diseno.md); diagrama en [flujo_integrador.html](./flujo_integrador.html).

## 0. Estado actual

**Cadena de una corrida:**

```
pl_int_orquestador ──► nb_int_orquestacion (INICIO) ──► ForEach (8 en paralelo) ──► pl_int_procesar_tabla ──► nb_int_orquestacion (FIN)
                                                                                    │
                                                    InvokePipeline pl_int_ext_<tipo> (resuelto por nombre)
                                                                                    │
                                                    nb_int_procesar_tabla: staging → Bronze (append) → Silver (merge/full),
                                                    reconciliación y marca de agua
```

**Extractores:**

| Tipo | Pipeline | Cómo extrae | Estado |
|---|---|---|---|
| `SQLSERVER` | `pl_int_ext_sqlserver` | Copy con consulta; NOLOCK opcional | **Probado** (con gateway) |
| `AZBLOB` | `pl_int_ext_azblob` | Copy de archivos JSON, CSV o Parquet | **Probado** (JSON) |
| `SHAREPOINT` | `pl_int_ext_sharepoint` → `nb_int_ext_sharepoint` | Notebook con Microsoft Graph; CSV o Excel | **Probado** |
| `POSTGRESQL` | `pl_int_ext_postgresql` | Copy con consulta | Armado, **sin probar** |
| `ADLS` | `pl_int_ext_adls` | Copy de archivos JSON, CSV o Parquet | Armado, **sin probar** |
| `S3` | `pl_int_ext_s3` | Copy de archivos JSON, CSV o Parquet | Armado, **sin probar** |
| `REST` | — | — | **No implementado** (ver 13) |
| `SAPHANA`, `SAPBW` | — | — | No implementado |

**Destinos (estándar por capas):** Bronze `lh_bronze.<origen>.<tabla>` (particionada por `_fecha_proceso`), Silver `lh_silver.<origen>.<tabla>` (o `nombre_destino`), staging `lh_bronze.stg.<origen>_<tabla>`. `<origen>` es la abreviatura del registro de orígenes de la app (sección 3).

**Nombres:** los items del integrador conservan su prefijo propio como excepción al estándar (`nb_int_*`, `pl_int_*`, `pl_int_ext_<tipo>`, `env_int_<perfil>`, `lh_int_control`, `vl_int_config`). Las funciones, variables y parámetros de las notebooks están en inglés; los contratos de datos (columnas del log, claves de la metadata y del JSON que se intercambia con los pipelines y la app) siguen en español. Los parámetros de los pipelines están en español. Detalle en [contratos_integrador.md](./contratos_integrador.md), sección 4.

## 1. Principio: separar extracción de procesamiento

```
EXTRACCIÓN (depende del origen)                    PROCESAMIENTO (igual para todos)
origen ──extractor──► lh_bronze.stg.<origen>_<tabla>  ──►  Bronze (append + auditoría) ──► Silver (merge/full, nombres, tipos, reconciliación)
```

Todo lo que pasa **después de staging** es independiente del origen (`nb_int_procesar_tabla`). Cada tipo de origen tiene su propio **extractor** y todos entregan lo mismo.

### Contrato del extractor

| Recibe | Entrega |
|---|---|
| El objeto `tabla` que arma `nb_int_orquestacion`: configuración común + extensión de su tipo (sección 3), `id_conexion`, la consulta (`query`) o el objeto `lectura` (archivos) | La tabla `lh_bronze.stg.<tabla_staging>` reescrita con los datos de esta corrida |
| `marca_desde` ya aplicada en la consulta o en `lectura` | `filas_leidas` y `filas_escritas` (valor de retorno del pipeline) |
| | En caso de error: falla con el mensaje del origen |

- El extractor **no escribe el log, ni Bronze, ni Silver**. `marca_hasta` la calcula `nb_int_procesar_tabla` sobre staging (o es el límite de fechas de modificación, en archivos).
- En archivos, si no hubo archivos nuevos el extractor informa 0 filas y no toca staging; la notebook no lo lee.
- **Reintentos:** la actividad que lee el origen (Copy o la notebook de SharePoint) se reintenta 2 veces, con 2 minutos entre intentos (`POLICY_EXTRACCION`; se cambia con `INT_RETRY_EXTRACCION`). Es seguro porque solo reescribe staging. Bronze y Silver no se reintentan: un error de datos se repetiría igual y el log quedaría con corridas duplicadas. Un error de datos en el Copy (un tipo que no entra) también se reintenta; solo cuesta tiempo.

## 2. Un subpipeline por tipo de origen

`pl_int_procesar_tabla` no tiene lógica por origen: **invoca al extractor del tipo** y después corre la notebook común. Agregar un origen es **sumar un pipeline**, sin tocar los que ya funcionan. Los extractores se definen en `integrador/build_pipelines.py` (diccionario `EXTRACTORES`).

**SQL Server:**

- `InvokePipeline` **acepta** `pipelineId` como expresión, así que no hay switch. `nb_int_orquestacion` busca en el workspace los pipelines `pl_int_ext_<tipo>` por nombre y pasa `id_extractor` en el objeto de la tabla. Si el tipo no tiene extractor, la tabla queda inválida con un aviso.
- El extractor devuelve `filas_leidas` y `filas_escritas` con `pipelineReturnValue`. Con la actividad *Invoke pipeline* de Fabric, el padre lo lee en `activity('Extraer origen').output.properties.returnValue`, no en `output.pipelineReturnValue`.
- Si un extractor no devuelve los valores, llega `-1` y la reconciliación de Bronze falla con log, en lugar de cortar el pipeline sin registro.
- Si el extractor falla, `pl_int_procesar_tabla` registra BRONZE ERROR con el mensaje del origen (`nb_int_log_error`) y la marca de agua no avanza. Probado con una tabla inexistente.

**Resto de los extractores:**

| Pipeline | Cómo extrae | Estado |
|---|---|---|
| `pl_int_ext_postgresql` | Copy `PostgreSqlV2Source` con la consulta que arma la orquestación (identificadores con comillas dobles, `TIMESTAMP '…'` e `INTERVAL '<n> minutes'`) | Sin probar: falta una conexión PostgreSQL y una tabla de prueba |
| `pl_int_ext_adls` | `Switch` por formato (JSON, CSV, Parquet), un Copy por formato desde ADLS Gen2 | Sin probar: falta una conexión ADLS Gen2 |
| `pl_int_ext_azblob` | Igual que ADLS, con `AzureBlobStorageLocation` | **Probado** con archivos JSON |
| `pl_int_ext_s3` | Igual que ADLS, con `AmazonS3Location` / `AmazonS3ReadSettings` | Sin probar: falta una conexión Amazon S3 |

- La orquestación arma toda la lógica del origen (consulta u objeto `lectura`); los extractores solo la ejecutan.
- Los Copy de archivos agregan la columna `_archivo_origen` (ruta del archivo de cada fila), leen con comodines de carpeta y nombre y filtran por fecha de modificación (`modificado_desde` / `modificado_hasta`, en UTC).
- El *translator* de los Copy es estricto (`allowDataTruncation = false`). En JSON, la orquestación agrega `mapComplexValuesToString` y no usa `collectionReference`. Aun así, el Copy desanida los arreglos al leer (comprobado: una fila por elemento del arreglo en Bronze, con los campos de la raíz repetidos). Lo que quede anidado se guarda como texto JSON, y Silver termina de aplanar (sección 10).
- Los nombres de tipos del JSON de Copy para PostgreSQL **no están verificados**: si la primera prueba falla, se ajusta `build_pipelines.py`.
- La app muestra PostgreSQL, ADLS y S3 como «(sin probar)» en el tipo de origen.

### SharePoint por notebook

El conector de Fabric **SharePoint Online File (Preview)** solo admite cuenta organizacional o identidad del workspace, y la API de SharePoint rechaza el acceso sin usuario con **secreto** (exige certificado). Con un service principal que solo tiene secreto, la conexión de Fabric da «credenciales inválidas». Por eso SharePoint se lee con una notebook, por **Microsoft Graph**, que sí acepta el secreto:

- `pl_int_ext_sharepoint` ejecuta `nb_int_ext_sharepoint` (parámetro `table_json`, el objeto `tabla`) y devuelve las filas que informa la notebook en su `exitValue` (mismo contrato que los demás extractores).
- La **conexión** de la app (tipo `SHAREPOINT`) no tiene id de Fabric: guarda la URL de Key Vault y los **nombres** de los secretos (client id, client secret, tenant). Por ejemplo, Key Vault `mi-kv` con los secretos `sp-integrador-client-id`, `sp-integrador-secret` y `tenant-id`. La notebook los lee con `notebookutils.credentials.getSecret`; los valores nunca pasan por la app ni por el log. Si la conexión no tiene los cuatro datos, la orquestación marca la tabla como inválida.
- La **tabla** (extensión `OrigenArchivo`): sitio (`sites/<nombre>`), carpeta de la biblioteca de documentos (se leen solo los archivos de esa carpeta, sin subcarpetas), patrón de archivo, formato **CSV** o **EXCEL** (hoja opcional; vacía = la primera) y encabezado. Incremental por archivos nuevos, igual que Blob.
- Lee todo como texto (Bronze crudo); solo las celdas vacías quedan en nulo. CSV en UTF-8 o Windows-1252; si la primera línea es `SEP=,` se usa ese separador. Sin encabezado, las columnas se llaman `col_1`, `col_2`… Agrega `_archivo_origen`. El tipado lo hace Silver (en CSV y Excel también infiere números y booleanos, sección 10).
- El service principal necesita solo permiso de **lectura** sobre los sitios que se usan.

**Observaciones de las pruebas:** las cargas full de carpetas con decenas de archivos CSV y Excel coincidieron exacto (archivos, filas por archivo y columnas) con las cargas que ya existían por otra vía. Las tablas Bronze con nombres de columna con espacios (Excel) usan *column mapping* de Delta y no se ven en el SQL endpoint (Silver sí, porque queda en snake_case). Las fechas de Active Directory en formato numérico (19 dígitos) quedan como `decimal`: conviene revisarlas.

## 3. Metadata: común + extensión por tipo

**Implementado para bases de datos y archivos.** La metadata la administra la app (SQL Database replicada en OneLake) y el integrador la lee por shortcuts `app_*` en `lh_int_control.dbo` (`read_table_configs()` en `nb_int_utils`).

- **`TablaIngesta`**: lo común. Nombre lógico, proyecto, origen, tipo de origen, conector, tipo de carga, claves, desempate, filtro de destino, incremental (sección 4), perfil de cómputo, activa en DEV y auditoría.
- **Una entidad de extensión por familia**, 1:1 con la tabla por `tabla_id`:

| Entidad | Tipos | Campos |
|---|---|---|
| `OrigenBaseDatos` | `SQLSERVER`, `POSTGRESQL` (a futuro `SAPHANA`, `SAPBW`) | `base`, `esquema`, `tabla` (sin esquema), `filtro_origen`, `usar_nolock` |
| `OrigenArchivo` | `ADLS`, `AZBLOB`, `S3`, `SHAREPOINT` | `contenedor` (contenedor, bucket o sitio `sites/<nombre>`), `carpeta` (en Storage admite comodines, por ejemplo `pedidos/*/*/*`), `patron_archivo` (vacío = todos), `formato` (`JSON`, `CSV`, `PARQUET`; `EXCEL` solo SharePoint; SharePoint solo `CSV` y `EXCEL`), `delimitador` (obligatorio en CSV), `con_encabezado`, `hoja_excel`, `coleccion_json` (sección 10) |
| `OrigenRest` | `REST` | No implementada. Propuesta: endpoint relativo, método, parámetros, paginación, ruta a los registros y parámetro incremental |

- La app muestra el formulario de cada familia y valida sus campos con las mismas reglas que `validate_table_config()` del integrador.
- La orquestación arma el objeto `tabla` (común + extensión) para el extractor. Si el espejo de `OrigenArchivo` todavía no existe, se toma como sin extensión; las columnas agregadas después (por ejemplo `hoja_excel`) se completan con nulo hasta que llegan al espejo.

### Destino según el estándar por capas

- Bronze `lh_bronze.<origen>.<tabla>`, particionada por `_fecha_proceso` (se aplica al crear la tabla). Silver `lh_silver.<origen>.<tabla>`, o `nombre_destino` si se indica. **Sin prefijo `t_`**.
- `<tabla>` es el campo `nombre` en snake_case. La app sugiere el nombre de la tabla del origen (Silver es espejo 1 a 1) o, en archivos, el nombre del archivo puntual o `contenedor_carpeta`.
- `<origen>` es la abreviatura del sistema fuente, elegida del **registro de orígenes** de la app (`SistemaOrigen`, pantalla *Orígenes*, solo administradores; también se puede crear desde el formulario de la tabla, solo administradores). Se define **por tabla y no por conexión**, porque una conexión (un DW, una cuenta de storage) da acceso a varios sistemas. Por ejemplo, `erp` o `ventas`.
- El **proyecto** es solo un agrupador (filtros de la app, filtro `proyecto` del orquestador) y **no define el esquema**. `unidad_aplicativa` queda opcional e informativo (no está en el formulario).
- La clave única de la tabla es `origen|nombre`. El orquestador rechaza dos tablas activas con el mismo destino Silver.
- El integrador exige `origen` en snake_case, pero **no lo contrasta con el registro**: el registro lo aplica la app.

## 4. Carga incremental (marca de agua)

**Implementado para bases de datos y archivos; probado en SQL Server y Blob.**

| Campo en `TablaIngesta` | Ejemplo |
|---|---|
| `columna_incremental` | `FechaModificacion` (en archivos, `$modificacion_archivo`) |
| `tipo_incremental` | `fecha` o `numero` |
| `solape` | `120` (minutos si es fecha, unidades si es número; vuelve a leer un margen para no perder registros que llegan tarde) |

- El integrador guarda, por tabla, la última `marca_hasta` de una carga **Silver OK** en `t_int_estado_tabla` (`lh_int_control.dbo`: `id_tabla`, `columna_incremental`, `tipo_incremental`, `marca` como texto ISO o número, `id_ejecucion`, `actualizado_en`).
- En cada corrida calcula `marca_desde = última marca − solape`. Solo lee incremental si ya hay carga Silver OK y la marca se guardó con la misma columna y tipo; si cambian, vuelve a leer completo.
- **Primera carga, o sin marca:** trae todo (con el corte a D-1 si es por fecha).
- Si una carga falla, la marca no avanza y la siguiente corrida vuelve a traer desde el mismo punto. **No se pierden cambios.** La marca nunca retrocede.
- Requiere `tipo_carga = merge` (el solape genera filas repetidas que el merge resuelve por clave).
- **No detecta borrados en el origen.** Si eso importa, la tabla tiene que ser full. La carga full periódica de tablas incrementales queda **fuera de alcance por ahora**.
- `filtro_origen` es un filtro adicional fijo (por ejemplo, `Empresa = 'AR'`) y **se aplica siempre**, también en la primera carga.
- El log (`detalle` de BRONZE y SILVER) registra `modo_lectura`, `marca_desde`, `marca_hasta` y `hasta_exclusivo`.

**Por origen:**

| Origen | Condición |
|---|---|
| SQL Server | fecha → `[col] >= DATEADD(minute, -solape, CAST('<marca>' AS datetime2))`; número → `[col] >= <marca − solape>` |
| PostgreSQL (sin probar) | `"col" >= TIMESTAMP '<marca>' - INTERVAL '<solape> minutes'` y `"col" < TIMESTAMP '<fecha_proceso>'` |
| Archivos (ADLS, Blob, S3, SharePoint) | Por **archivos nuevos** (fecha de modificación), no por una columna del dato: `modificado_desde = marca − solape` y `modificado_hasta = fecha_proceso 00:00` (D-1; en UTC, convertido desde la hora de Argentina). La marca que se guarda es ese límite, **haya o no archivos nuevos**. Sin incremental se leen todos los archivos que coinciden |

**Corte a D-1:** las tablas incrementales con columna de tipo **fecha** leen como máximo hasta el día anterior a la fecha de proceso (`[col] < CAST('<fecha_proceso>' AS datetime2)`), también en la primera carga. Así la marca nunca pasa del final de D-1 y la corrida siguiente retoma desde ahí, sin perder ni duplicar. La fecha de proceso es el día del disparo en hora de Argentina (si se reprocesa un día, el corte se mueve con ella). No hay excepción por tabla. Las tablas **full** traen todo, incluido el día actual, y las incrementales por número no tienen corte. Las filas modificadas el día de la fecha de proceso quedan para la corrida del día siguiente.

**Cargas vacías:** una carga Silver OK sin datos no cuenta como «la tabla tiene datos» (D06). Si la primera carga viene vacía, la siguiente se trata igual como primera carga.

**Prueba:** la primera corrida leyó la tabla completa; la segunda leyó solo las filas nuevas (incremental), con 0 diferencias. La marca coincide exactamente con el máximo del origen, sin corrimiento de zona horaria.

## 5. Concurrencia

### 5.1 Cargas superpuestas de la misma tabla (implementado)

Si se lanza una carga de una tabla mientras otra corrida la está procesando (por ejemplo, dos «Cargar DEV» seguidos), las dos comparten staging y la segunda puede decidir «primera carga» antes de que la primera cree Silver (falso error D06). Por eso:

- `nb_int_orquestacion` busca en el log las orquestaciones con INICIO sin FIN de las últimas 12 h, confirma con la API de Fabric que sigan en curso (el `run_id` es el id de la ejecución de `pl_int_orquestador`), les aplica sus mismos filtros y **omite** las tablas que ya están cargando. Queda un AVISO `tablas_omitidas`, que **no es un error**: la orquestación termina OK y la app lo muestra como aviso.
- `nb_int_procesar_tabla` revisa el log **al momento de escribir Silver** para el control D06, en lugar de usar lo que vio el orquestador al arrancar.
- Probado con dos corridas de la misma tabla lanzadas con un minuto de diferencia: la segunda omitió la tabla y terminó OK.

### 5.2 Concurrencia por conexión («carriles») — propuesta, no implementada

**Problema:** con muchas tablas, el paralelismo global (`batchCount`, hoy 8) no alcanza. Si 20 tablas del mismo origen arrancan juntas, se satura el servidor o el gateway; si limitamos el global, los orígenes distintos se esperan entre sí. Además, en Fabric `batchCount` **no puede ser dinámico**.

**Propuesta:**

- `Conexion.max_paralelo`: cuántas extracciones simultáneas soporta esa conexión (por ejemplo, un DW = 4, una API = 1). Hoy el campo no existe.
- `nb_int_orquestacion` reparte las tablas de cada conexión en `max_paralelo` **carriles**, balanceados por duración histórica.
- El orquestador recorre los carriles en paralelo (`ForEach`, `batchCount` fijo alto, por ejemplo 20). Cada carril es un `pl_int_procesar_carril`, que procesa sus tablas **en secuencia**.

```
DW-ORIGEN (max 4)   carril 1: t1 → t5 → t9
                    carril 2: t2 → t6
                    carril 3: t3 → t7
                    carril 4: t4 → t8
Postgres (max 2)    carril 5: p1 → p3
                    carril 6: p2
API (max 1)         carril 7: r1 → r2 → r3
```

Así, cada origen nunca recibe más de `max_paralelo` consultas simultáneas, y distintos orígenes avanzan en paralelo.

## 6. Particularidades por origen

| Origen | Lo que hay que resolver |
|---|---|
| **PostgreSQL** | Conexión (probablemente con gateway) y diferencias de tipos: `boolean`, `numeric` sin precisión, `jsonb`, `timestamp with time zone`. Mapear a tipos Delta en el Copy o en staging |
| **S3 / ADLS** | Conexión de Fabric (access key o rol en S3). Varios archivos por corrida → staging los une. Definir qué pasa si un archivo cambia de columnas |
| **Blob** | Resuelto para JSON. Usar SAS o service principal de solo lectura, no la clave de cuenta. Si la cuenta tiene soft delete o eventos de Blob, no admite el endpoint de ADLS Gen2 ni la identidad del workspace: va como `AZBLOB` |
| **SharePoint** | Resuelto con notebook y Graph (sección 2). El service principal solo necesita leer los sitios que usa |
| **REST** | Autenticación (OAuth/API key en Key Vault), paginación, límites de requests (`max_paralelo = 1` por defecto) y JSON anidado. Plan en la sección 13 |
| **SAP** | Implementar cuando se necesite, aplicando el mismo contrato |

La reconciliación de tolerancia 0 es igual para todos: filas que informa el extractor = filas en staging = filas agregadas a Bronze; lote = Silver.

## 7. Escalabilidad de Spark

Hoy **cada tabla levanta su propia sesión de Spark** (1–2 min). Con carriles, las tablas de un carril podrían **compartir sesión** (alta concurrencia con *session tag*). Pendiente de evaluar.

**Perfil de cómputo por tabla (implementado).** Cada tabla elige `perfil_computo` en la app:

| Perfil | Environment | Pool | Arranque medido |
|---|---|---|---|
| `small` | `env_int_small` | `pool_int_small` (Small) | ~2 min 25 s |
| `medium` (por defecto) | `env_int_medium` | Starter Pool (Medium) | ~1 min 20 s |
| `large` | `env_int_large` | `pool_int_large` (Large) | no medido |

- Hay un solo notebook, `nb_int_procesar_tabla`. Su primera celda es un `%%configure` parametrizado (`environment_id`, `environment_name`) que elige el environment.
- `nb_int_orquestacion` resuelve los ids buscando los environments `env_int_<perfil>` del workspace por nombre (sin ids fijos; en otro ambiente alcanza con crear environments con los mismos nombres) y los pasa en el objeto de la tabla (`env_id`, `env_name`).
- El log (`detalle` de BRONZE y SILVER) registra `perfil_computo`, el `environment_id` real de la sesión y `spark_app_id`.
- Configuración de referencia, todos con runtime 1.3: small usa `pool_int_small` (4 vCores, 28 GB, hasta 2 executors), medium el Starter Pool (8 vCores, 56 GB) y large `pool_int_large` (16 vCores, 112 GB, hasta 5 executors).

**Lección: verificar que los environments estén publicados con su pool.** Las corridas usan la versión **publicada** del environment, no la de edición. Una publicación puede terminar al instante sin tomar los cambios, y entonces todas las corridas usan el pool anterior aunque el log diga otro perfil. Para verificar la versión publicada: `GET /environments/{id}/sparkcompute`; la de edición es `/staging/sparkcompute`.

### 7.1 Perfil sugerido según el uso real (implementado)

- **Vínculo corrida ↔ sesión:** cada tabla corre en su propia sesión de Spark (sin alta concurrencia). `nb_int_procesar_tabla` guarda `spark_app_id` en el `detalle` del log.
- **`nb_int_metricas_spark`** (la llama `nb_int_mantenimiento` al final, a las 00:00; si falla, deja un AVISO y no afecta la limpieza): mide las corridas de los últimos `days` (3 por defecto) que todavía no están medidas. Para cada una consulta `allexecutors` y `stages` en `/notebooks/{nb}/livySessions/{livyId}/applications/{appId}` y escribe `t_int_metricas_spark`: executors y vCores por executor; memoria pico (`peakMemoryMetrics.OnHeapUnifiedMemory / maxMemory`) y heap pico; *spill* a disco y a memoria; % de CPU y % de GC; duración de Spark y datos leídos.
- **Regla** (`t_int_perfil_sugerido`, se recalcula completa en cada corrida), sobre las últimas 5 corridas con Silver OK **con el perfil actual**; hacen falta al menos 3:

| Resultado | Condición |
|---|---|
| **SUBIR** | En 2 o más corridas hubo *spill* a disco o memoria pico ≥ 85 % |
| **REVISAR** | Lo mismo, pero ya está en large |
| **BAJAR** | En todas las corridas: 1 executor, sin *spill* y memoria pico < 30 % |
| **MANTENER** | Cualquier otro caso |
| **SIN_DATOS** | Menos de 3 corridas medidas con el perfil actual |

- **App:** la ficha de la tabla muestra «Uso de Spark» (sugerencia con su motivo y las métricas de cada corrida) con un selector de perfil para el dueño o un administrador; Monitoreo › Cómputo lista las tablas con un cambio sugerido. El cambio nunca es automático y no se edita ningún notebook. El selector lista los environments `env_int_*` con su pool real (función `listarPerfiles`).
- **Observación:** en tablas chicas en medium la regla suele sugerir **BAJAR a small** (1 executor, sin *spill*, memoria pico < 1 %). Pero small arranca más lento y escala a más executors (en una prueba, 3 executors de 4 vCores y el triple de tiempo de Spark que medium con 1 executor de 8 vCores), así que puede costar **más**. Antes de aplicar la sugerencia, comparar las CU en Capacity Metrics.

### 7.2 Prueba de volumen (DEV)

15 tablas de una misma base en un proyecto aislado: 13 full y 2 incrementales, de miles a más de 10 millones de filas, con perfiles small, medium y large. Una sola conexión y ForEach de a 4. Dos corridas (carga inicial y siguiente): todas OK y 0 diferencias de conciliación; las incrementales leyeron solo el solape.

- **El tiempo lo domina el arranque, no el volumen.** Una tabla chica tarda de 1,5 a 2 min: de 1 a 1,5 min son la invocación del pipeline, el Copy y el arranque de Spark; Bronze más Silver suman unos 0,4 min. La tabla de más de 10 millones de filas (full, large) tardó solo el doble que una de mil.
- **Sin saturación con 4 en paralelo:** los arranques fueron parejos y el origen no mostró demoras.
- **Palancas, en orden de impacto:** (1) compartir la sesión de Spark (alta concurrencia con *session tag*), que ahorra casi 1 min por tabla y requiere habilitar una opción del workspace compartida con los demás pipelines; (2) más paralelismo con carriles por conexión; (3) mover a incremental las tablas grandes que hoy son full.
- **Calidad del origen:** no toda tabla con fecha de actualización sirve para incremental: si la columna tiene nulos o la clave natural se repite con valores distintos, la tabla va como full.
- **Costo de las full grandes:** cada corrida full agrega la tabla completa a Bronze. Con 7 días de retención, Bronze acumula unas 7 copias.
- **Esquemas nuevos:** el integrador crea el esquema de Bronze y Silver al escribir la primera tabla, y queda visible en el endpoint SQL.

### 7.3 Prueba escalonada de paralelismo (DEV)

Las mismas 15 tablas, en carga inicial y con distinto `batchCount` del ForEach (variable `INT_BATCH` de `build_pipelines.py`).

| Paralelismo | Duración del orquestador | Tandas | Tiempo por tabla (1.ª tanda) | Cola de Spark |
|---|---|---|---|---|
| 4 | 13,9 min | 4 | 1,5–2,5 min | 0 s |
| 8 | **8,1 min** | 2 | 2,2–2,5 min | 0 s |
| 12 | 8,2 min | 2 | 2,2–2,7 min | 0 s |

- De 4 a 8 el tiempo baja casi a la mitad. De 8 a 12 no mejora con 15 tablas (siguen siendo 2 tandas).
- **Spark no es el límite:** ninguna sesión esperó en cola, ni siquiera con 12.
- **El límite aparece en el origen:** con 12 aparecieron consultas suspendidas en el servidor de origen y el arranque más el Copy subió levemente.
- **Consumo de CU:** cada tabla consume del orden de cientos de CU(s), mitad notebooks y mitad movimiento de datos. El paralelismo no cambia el total, solo lo concentra: conviene evitar las cargas grandes en las horas pico de la capacidad.

**Decisión: 8 en paralelo** es el valor por defecto en `build_pipelines.py`. Con los carriles, limitar cada conexión según lo que soporte su origen. Para crecer más, compartir la sesión de Spark.

## 8. Mantenimiento

| Tarea | Frecuencia | Detalle |
|---|---|---|
| Retención de Bronze | Diaria, 00:00 | Borra filas con `_fecha_proceso` de más de **7 días**, **conservando siempre la última carga** de cada tabla. Silver solo se puede reconstruir desde Bronze dentro de esa ventana |
| Compactación y limpieza | Diaria, 00:00 | `OPTIMIZE` y `VACUUM` (168 h) de Bronze, staging y Silver |
| Marcas de agua huérfanas | Diaria, 00:00 | Borra de `t_int_estado_tabla` las tablas que ya no existen en la app |
| Control de identidad | Diaria, en el mantenimiento | Dueños de las programaciones (sección 14.1) |
| Métricas de Spark y perfil sugerido | Diaria, al final del mantenimiento | `nb_int_metricas_spark` (sección 7.1) |

- `nb_int_mantenimiento` (parámetros `bronze_retention_days` = 7, `dry_run` = 0/1, `run_id`, `trigger_type`; si `trigger_type` viene vacío, lo detecta por la API de Fabric). Solo toca las tablas registradas en la app, activas o no, y nunca otras tablas de los lakehouses. Registra INICIO y FIN con capa `MANTENIMIENTO` y el detalle por tabla.
- Se programa a través de `pl_int_mantenimiento`, todos los días a las 00:00 (hora de Argentina), con `dry_run = 0`, en cada ambiente (sección 14).

## 9. Cómo se incorpora un origen nuevo

1. Crear la conexión de Fabric en cada ambiente (credenciales y gateway si hace falta). Si el origen se lee con notebook, guardar las credenciales en Key Vault.
2. Implementar `pl_int_ext_<tipo>` respetando el contrato (sección 1) en `EXTRACTORES` de `build_pipelines.py`. La orquestación lo encuentra por nombre.
3. Registrar el tipo: `TIPOS_ORIGEN_IMPLEMENTADOS` en la app (`rayfin/data/dominios.ts`) e `IMPLEMENTED_SOURCE_TYPES` en `nb_int_utils`; la familia en `EXTENSION_POR_TIPO` / `EXTENSION_BY_SOURCE_TYPE`; la extensión, el formulario y la validación en la app; y la forma de armar la lectura en `nb_int_orquestacion`. Si se lee con notebook, sumarlo a `TIPOS_ORIGEN_KEY_VAULT` / `KEY_VAULT_SOURCE_TYPES`.
4. Cargar la conexión en la app (pantalla *Conexiones*) y, si hace falta, el origen en *Orígenes*. Darle al service principal permiso *User* sobre la conexión (sección 14).
5. Probar con una tabla: carga inicial, incremental, falla y reconciliación. Mientras no esté probado, dejarlo en `TIPOS_ORIGEN_SIN_PROBAR`.
6. Habilitar en PROD.

## 10. Tipado y calidad en Silver

El framework pide «Silver tipado». Si Silver tomara el tipo que deja el Copy en Bronze, sería correcto solo con orígenes bien tipados: los `float` quedarían `double`, las fechas guardadas como texto quedarían texto, y en JSON/CSV el tipo lo adivinaría el Copy.

**Regla:**

- **Primera carga (no existe Silver):** el integrador infiere el tipo y **crea Silver tipada**. Elige el tipo más estricto que cumplen el 100 % de los valores no nulos:
  - Texto con fechas → `timestamp` o `date`, en cualquier origen. Formatos: ISO (con o sin fracción y `T`), `dd/MM/yyyy`, `MM/dd/yyyy` y `yyyy/MM/dd`, con o sin hora. Acepta varios formatos si cada valor entra en alguno. `dd/MM` y `MM/dd` se distinguen con valores > 12; si no hay ninguno se asume `dd/MM` y queda a revisar; si hay de los dos órdenes, queda texto.
  - `float` → `decimal`, en cualquier origen. Escala = decimales reales (mínimo 4); precisión 18, o 38 si no alcanza. Se verifica que la conversión sea exacta; si no, `decimal(38,18)`. Fuera de rango, queda `double` y a revisar.
  - Texto con números o `true`/`false` → `int`, `bigint`, `decimal` o `boolean` **solo en CSV y Excel**. En bases de datos y JSON el origen ya distingue texto de número: un número como texto suele ser un código (CP, CUIT, EAN).
  - No se tocan las claves, las columnas de auditoría ni las que ya vienen con otro tipo.
- **A revisar:** fechas ambiguas, columnas sin valores, pocas filas (< 50) o `float` con muchos decimales. Se registran como AVISO (`tipos_a_revisar`) y la app los muestra. Silver se crea igual. Los tipos elegidos quedan en `detalle.tipos_inferidos`.
- **Cargas siguientes:** **Silver manda.** El lote se convierte a los tipos de Silver y, si un valor no nulo no entra (formato de fecha nuevo, día/mes invertido, más decimales que la escala, ceros a la izquierda hacia un número), **la carga falla** con la columna y ejemplos. Reemplaza el error D11 por cambio de tipo; D11 sigue para columnas que dejan de venir.
- **Sin tabla de control:** el esquema es el de la propia tabla Delta. El formato de las fechas que llegan como texto queda en los metadatos de la columna (`formato_origen`).
- El parser de fechas corre en modo estricto (`spark.sql.legacy.timeParserPolicy = CORRECTED`).
- **Fechas anteriores a 1900:** por ejemplo una «fecha cero» `1899-12-30`. Se escriben y leen tal cual con `spark.sql.parquet.*RebaseMode* = CORRECTED`; con el modo por defecto Spark aborta la escritura de Bronze.
- Corregir un tipo ya creado exige recrear Silver.

**Otras reglas genéricas:**

- **Desempate** (`TablaIngesta.columna_desempate`, solo merge): si una clave llega repetida con valores distintos en la misma carga, se conserva la fila con el mayor valor de esa columna; a igual valor, la del archivo más reciente (`_archivo_origen`). Las filas descartadas quedan en `detalle.versiones_anteriores_descartadas`. Sin desempate, la carga sigue fallando (D07). Sirve, por ejemplo, para orígenes que reenvían el mismo registro en varios archivos.
- **Claves nulas:** la carga falla.
- **Caída de volumen** (`TablaIngesta.umbral_caida_volumen`, solo full): si el lote trae menos de ese % de las filas que va a reemplazar en Silver (50 por defecto, 0 = sin control), la carga falla con `CAIDA_VOLUMEN` sin tocar Silver (D26). Si la baja es real, se baja el umbral en la app y se vuelve a cargar.
- **Aplanado de JSON** (`OrigenArchivo.coleccion_json`, por ejemplo `rows, rows.Detalle`): los arreglos que quedaron como texto JSON en Bronze se parsean y desanidan en Spark, en orden; los objetos se expanden en columnas y los nombres quedan sin la ruta (`rows.Detalle.Cantidad` → `Cantidad`; si chocan se prefija el padre). Un arreglo vacío no genera filas (como `explode`); se informa en `detalle.aplanado_json.filas_sin_elementos`. Si el Bronze ya viene desanidado por el Copy (columnas con ruta), se descartan las filas de arreglos vacíos y se simplifican los nombres. Los números con decimales que Spark obtiene al parsear esos arreglos quedan `decimal(38,10)`; el resto del tipado sigue la regla de arriba.

**Mensajes de error en el log:** `mensaje_error` se resume: se sacan las líneas del stack de Java y la causa raíz (`Caused by`) va primero, como «Causa raiz: …». Categoría de error `DATOS` para fechas antiguas / *rebase*.

**Pruebas:** prueba sintética en Fabric (inferencia y conversiones que deben fallar), todas OK. Con archivos JSON reales: la primera carga creó las fechas como `timestamp` (una de ellas con dos formatos) y los importes como `decimal`, con un solo aviso (un importe con 14 decimales de redondeo). La segunda carga se convirtió sin errores, con 0 diferencias.

## 11. Decisiones

| # | Tema | Decisión | Estado |
|---|---|---|---|
| M1 | Separar extracción en subpipelines por tipo | Sí | Implementado |
| M2 | Metadata común + extensión por tipo | Sí | Implementado: base de datos y archivos |
| M3 | Marca de agua genérica con solape | Sí. El full periódico para detectar bajas queda para más adelante | Implementado |
| M4 | Concurrencia por conexión con carriles | Sí | **Pendiente**. Solo está el control de cargas superpuestas |
| M5 | REST con JSON complejo | Staging como texto JSON + aplanado en la notebook | Aplanado genérico implementado para archivos JSON; REST pendiente |
| M6 | Orden de implementación | (1) contrato del extractor + `pl_int_ext_sqlserver` + marca de agua; (2) carriles; (3) PostgreSQL; (4) S3; (5) REST | Se adelantaron archivos (Blob) y SharePoint; carriles sigue pendiente |
| M8 | Esquema de destino | `lh_*.<origen>.<tabla>` con el registro de orígenes de la app; sin prefijo `t_`. Reemplaza «proyecto = esquema» (D17) | Implementado |
| M9 | Tipado de Silver | Inferencia en la primera carga; después Silver manda y la carga falla si un valor no entra | Implementado |
| M10 | SharePoint | Notebook con Microsoft Graph y credenciales en Key Vault, no conector de Fabric | Implementado |
| M11 | Cargas superpuestas | Se omiten con AVISO `tablas_omitidas`, sin error | Implementado |

## 12. Migrar un proceso existente al integrador

Cuando el integrador reemplaza una carga que ya existe (otro ETL, notebooks propias, Databricks), **el proceso actual no puede verse afectado** hasta que el nuevo corra sin errores y coincida con él:

- Todo acceso del integrador a lo existente es **de solo lectura**: storage (no se mueven ni se borran archivos) y bases (usuarios de solo lectura nuevos, nunca los administradores del proceso actual).
- El integrador **no escribe** en las bases ni en el storage del proceso actual. Su destino es `lh_silver`.
- **Separación por capas:** Bronze guarda los datos tal cual llegan; Silver aplana, tipa y quita duplicados por clave; las reglas de negocio (exclusiones, cruces con otros sistemas, registros de prueba) van a **Gold**, que lee solo de Silver.
- Lo que el proceso viejo resolvía con lógica propia se mapea a reglas genéricas por tabla: aplanado de JSON (`coleccion_json`), desempate por una fecha (`columna_desempate`), tipado de Silver (montos `float` → `decimal`), fecha de carga como columna de auditoría (`_fecha_carga`).

**Pasos:**

1. Conexiones de solo lectura.
2. Configurar las tablas en la app y probar en DEV.
3. Carga del histórico a Silver, si hace falta (una vez).
4. Corrida en paralelo con comparación diaria de conteos y claves contra el proceso actual.
5. Relevar los consumidores del proceso actual y pasarlos a Silver o Gold.
6. Recién ahí, apagar el proceso actual. Lo decide el equipo, no el integrador.

**Lección: carpetas con muchos archivos.** El Copy lista todos los archivos debajo de `carpeta` antes de filtrar por fecha de modificación. Con carpetas por fecha que acumulan millones de archivos por año (`<raiz>/AAAA/MM/DD/`), leer desde la raíz no escala. Pendiente: que la carpeta admita la fecha (por ejemplo `<raiz>/{AAAA}/{MM}/{DD}`) y que el extractor recorra solo los días entre la marca y D-1.

**Seguridad:** no dejar URLs firmadas (por ejemplo, de un Logic App con `sig=`) ni tokens escritos en definiciones de pipelines o notebooks; leerlos desde Key Vault.

## 13. Orígenes REST y APIs (plan)

| Caso | Recomendación |
|---|---|
| API con token (REST o GraphQL, con paginación propia) | Extractor por **notebook** con el token en Key Vault, mismo patrón que SharePoint |
| API accesible solo por gateway (por ejemplo, JSON-RPC en la red interna) | **Copy REST** con gateway (`pl_int_ext_rest`) |
| APIs de Microsoft Graph (Entra, dispositivos) | Notebook con Graph y service principal en Key Vault, igual que SharePoint |

- Los tokens y secretos van siempre en Key Vault, nunca en el código; el service principal tiene solo los permisos de lectura que necesita.
- `max_paralelo = 1` por defecto (sección 5.2) y JSON anidado aplanado en Silver (sección 10).

## 14. Identidades de ejecución

Un **pipeline** de Fabric se ejecuta con un usuario o un service principal, y la identidad depende de cómo se dispara:

| Disparo | Corre como | Comprobado |
|---|---|---|
| A demanda (portal, API, app) | El **último que modificó** el pipeline, sin importar quién lo lanza | Pipeline publicado por el SP y lanzado por un usuario: corrió como el SP |
| Programado | El **dueño de la programación** | Programación creada por un usuario sobre un pipeline del SP: corrió como el usuario |

Al **republicar** un pipeline (`updateDefinition`), Fabric recrea sus programaciones a nombre de quien publica, con otro id.

La identidad del workspace (WI) **no puede ejecutar pipelines** ni ser dueña de items. Sí ejecuta las **notebooks lanzadas desde un pipeline** y las invocaciones de pipelines hijos, a través de conexiones de Fabric con credencial *Workspace identity*.

**Implementado:**

- **Conexiones con WI:** una de tipo `Notebook` (por ejemplo `int_notebook_wi`) que `build_pipelines.py` agrega a todas las actividades Notebook, y una de tipo `FabricDataPipelines` (por ejemplo `int_pipelines_wi`) para `InvokePipeline`. Se configuran en `conexion_notebook` y `conexion_pipelines` de `ambientes/<nombre>.json`; sin `conexion_notebook`, la notebook corre con la identidad del pipeline.
- **`pl_int_mantenimiento`:** envuelve `nb_int_mantenimiento`, porque una notebook programada directamente corre con el dueño de la programación. La programación diaria (00:00) está en el pipeline, a nombre del SP.
- **Identidad en el log:** se registra en `detalle.identidad` (`identidad_del_workspace`, `service_principal:<oid>` o `usuario:<upn>`), en el INICIO de la orquestación y del mantenimiento y en el FIN de Bronze.
- **Pipelines a nombre del SP:** todos los pipelines `pl_int_*` se publican con el SP (`build_pipelines.py` con `service_principal_kv` o `INT_SP_KV`). La programación del orquestador también es del SP.
- **Prueba:** una orquestación con tablas de base de datos y de SharePoint terminó OK y las notebooks registraron `identidad_del_workspace`.

**Resumen por ambiente:**

| Qué | Identidad |
|---|---|
| Dueño de los pipelines y de sus programaciones; publicación (instalador) | Service principal |
| Notebooks e invocación de pipelines hijos | Identidad del workspace del ambiente (conexiones `Notebook` y `FabricDataPipelines` con WI) |
| Cargas manuales desde la app | El service principal (la app solo dispara el pipeline) |

- **Regla:** en PROD nadie edita pipelines a mano. Si alguien guarda un cambio, el pipeline pasa a correr a demanda con su usuario y sus programaciones pasan a su nombre. Las personas tienen rol Viewer y los cambios se publican con el instalador.
- **Permisos del SP:**
  - rol Contributor (o más) en el workspace;
  - permiso *User* en **cada conexión**: las de los pipelines (`int_notebook_wi`, `int_pipelines_wi`) y las de los orígenes registrados en la app. Una conexión nueva en la app también necesita ese permiso.
- **Permisos de la WI:** rol Contributor (API de Fabric: jobs, environments, sesiones de Spark) y lectura de secretos en Key Vault, incluidos los del SP.
- **Conviene un SP dedicado** al integrador, no uno compartido con acceso amplio.

### 14.1 Cambiar el service principal desde la app

Pantalla **Ambientes** (solo administradores), entidad `Ambiente` (una fila por ambiente, con su workspace). Guarda el Key Vault y los **nombres** de los secretos del SP (client id, client secret y, opcional, tenant), nunca sus valores.

Los botones lanzan `pl_int_identidad`. Su notebook `nb_int_identidad` corre con la WI, lee los secretos de Key Vault, obtiene un token del SP y opera como él:

- **Verificar** (no cambia nada) comprueba:
  - que el secreto sea válido;
  - el rol del SP en el workspace;
  - el permiso *User* en todas las conexiones, incluidas las de `app_conexion` del ambiente;
  - el dueño de las programaciones de los `pl_int_*` y de las notebooks `nb_int_*`.
- **Aplicar:** hace lo mismo que Verificar y, si todo está bien, republica los `pl_int_*` como el SP. Por la regla de la tabla de arriba, sus programaciones quedan a su nombre; si alguna sigue con otro dueño, la recrea. Si falta un permiso, no cambia nada.
- **Programar:** `sincronizarProgramacion` no programa con el usuario que habilita la tabla. Lanza `pl_int_identidad` en modo `programar`, que deja la programación diaria del orquestador a nombre del SP.

Resultado en la app: estado, rol, conexiones OK, pipelines republicados, programaciones de otro dueño y avisos. El log lo registra en la capa MANTENIMIENTO con el proceso `nb_int_identidad`.

**Procedimiento para cambiar de SP:**

1. Cargar los secretos del SP nuevo en Key Vault. La WI del ambiente necesita leerlos.
2. Un administrador de Fabric le da al SP nuevo rol Contributor en el workspace y *User* en cada conexión. La app no otorga permisos a propósito: haría falta darle demasiado poder a la WI.
3. En la app: Editar, Verificar y Aplicar.

- **Rotar el secreto del mismo SP:** se actualiza el valor en Key Vault con el mismo nombre. No hace falta Aplicar.
- **Recuperación:** `pl_int_identidad` también corre con el SP actual. Si ese SP ya no funciona (secreto vencido o borrado), el botón falla. Se resuelve republicando con el instalador y el SP nuevo: `INT_SP_KV=<vault>:<secreto_id>:<secreto_secret> python build_pipelines.py`.

**Pruebas:**

- **Verificar** detectó una conexión de origen sin permiso para el SP, la programación del orquestador a nombre de un usuario y una programación directa de `nb_int_mantenimiento`.
- **Aplicar:** un pipeline temporal publicado por un usuario pasó a correr como el SP. La programación del orquestador quedó a nombre del SP. Una segunda corrida no duplicó nada.
- **Alcance:** solo se tocan los pipelines con prefijo `pl_int_` (parámetro `prefijos`). Los pipelines ajenos al integrador que estén en el mismo workspace no se tocan.

**Control diario:** el mantenimiento compara los dueños de las programaciones de los `pl_int_*` con el SP de la última aplicación OK (log de `nb_int_identidad`). También detecta notebooks `nb_int_*` programadas directamente. Si encuentra algo, deja un AVISO en el log y no cambia nada; probado con una programación creada por un usuario.

Lo que **no** se puede controlar por API es quién modificó por última vez un pipeline: Fabric no lo expone. Lo cubren dos cosas:
- **Señal indirecta:** quien guarda un pipeline a mano pasa sus programaciones a su nombre, y eso el control sí lo detecta en los pipelines programados.
- **Regla de roles:** las personas tienen rol Viewer en PROD.

## 15. Pendientes

1. **Extractor REST** (`pl_int_ext_rest`): notebook + Key Vault para APIs con token; Copy + gateway para APIs internas (sección 13).
2. **Lectura por carpeta de fecha** en orígenes de archivos con muchos archivos (sección 12).
3. **Brechas con el estándar aún abiertas:** nombres de las columnas de auditoría contra el estándar; `filtro_origen` también filtra lo que llega a Bronze (Bronze deja de ser espejo completo); exigir clave primaria y fecha de actualización en el alta; docstrings en las notebooks.
4. **Carriles** por conexión (sección 5.2).
5. **Comparar CU** de small contra medium en Capacity Metrics (sección 7.1).
6. **Probar PostgreSQL, ADLS y S3** (faltan las conexiones).
7. **Vista previa de datos** en la app antes de guardar una tabla.
8. **Gold:** integrar las notebooks `nb_gold_*` con un disparador cuando terminan las Silver de las que dependen.
