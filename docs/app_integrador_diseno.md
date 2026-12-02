# App del integrador — Diseño funcional y modelo de datos

> **Estado:** en uso en DEV. Las diferencias entre el diseño inicial y lo implementado están en la sección 9.2.
> **Base:** el contrato del integrador ([contratos_integrador.md](./contratos_integrador.md)) y [multiorigen.md](./multiorigen.md).
> **Tecnología:** Fabric App (preview, Rayfin SDK 2.0.0). Herramienta de uso interno, con una instancia por instalación (empresa) y sin promoción entre ambientes.
> **Código:** `app_integrador/` en este repositorio. Reglas de UI: [.github/instructions/ui-app-integrador.instructions.md](../.github/instructions/ui-app-integrador.instructions.md).

## 1. Definiciones

| Tema | Definición |
|---|---|
| Ubicación | Workspace de la instalación (por ejemplo `WS-Integrador-DEV`), carpeta del integrador (por ejemplo `Integrador`) |
| Objetivos | (1) que los desarrolladores den de alta y prueben las tablas a ingestar; (2) que los administradores gestionen conexiones, orígenes, ambientes y PROD, y monitoreen |
| Administradores | Los emails de `INT_ADMIN_EMAILS` del `.env` de la instalación, compilados en `rayfin/data/admins.ts` |
| Habilitación y horarios de PROD | **Solo administradores** |
| Desarrolladores | Alta, edición y carga en DEV de sus tablas; historial de corridas |
| Alertas | Fuera del alcance de la app; van por otra vía |

## 2. Pantallas

| Pantalla | Ruta | Quién | Funciones |
|---|---|---|---|
| **Tablas** | `/tablas` | Todos | Lista con origen, destino Silver corto (`origen.tabla`), tipo de carga, estado en DEV, última carga (estado + fecha corta) y PROD. Búsqueda, filtro por origen, «Solo las mías», chips de filtro con contador (Todas, Con error, En curso, Pausadas, Sin carga reciente), orden por origen, destino o última carga y paginación de a 25. Los filtros quedan en la URL. Acciones en una sola línea: Editar, Cargar DEV, Pausar/Reactivar y, para administradores, Habilitar/Quitar PROD |
| **Nueva / Editar tabla** | `/tablas/nueva`, `/tablas/:id/editar` | Dueño o administrador | Tarjetas Origen → Carga → Carga incremental → Cómputo → Destino. Tipo de origen (los no implementados aparecen deshabilitados y los no probados como «(sin probar)»), conexión (solo las activas de DEV del mismo tipo), campos de base de datos o de archivos (incluye sitio, hoja de Excel, delimitador, encabezado y arreglos JSON a desanidar), clave, desempate, filtro de destino, incremental (por columna o por archivos nuevos) y perfil de cómputo. **Origen** desde el registro de orígenes (los administradores pueden crear uno sin salir del formulario), nombre sugerido, proyecto con sugerencias de los existentes y nombre en Silver opcional. Muestra cómo van a quedar Bronze y Silver y advierte si se cambia el destino de una tabla que ya tuvo cargas. Lo que se da de alta queda activo en DEV |
| **Detalle de tabla** | `/tablas/:id` | Todos (acciones según permiso) | Encabezado con badges (en curso, DEV, PROD) y acciones, incluida **Dar de baja** (administradores). Configuración en dos columnas con los destinos a ancho completo. **Horarios en PROD** como chips, con selector de 24 h para agregar (administradores) y las horas que tiene hoy la programación de Fabric. **Uso de Spark** (sugerencia de perfil, selector y métricas por corrida). **Historial de corridas** agrupado por ejecución (Bronze y Silver en una fila, con errores, reconciliación y avisos) |
| **Monitoreo** | `/monitoreo` | Administradores | Log en una ventana de 24 h, 7 o 30 días. KPIs clicables (OK, con error, en curso, colgadas > 60 min, avisos) que cuentan todas las corridas de la ventana y llevan a la pestaña que las explica. Pestañas **Resumen** (tablas con error en su última carga, tablas activas sin carga OK en 26 h, corridas colgadas, avisos), **Corridas** (filtros por estado y capa en la URL, «Ver más») y **Cómputo** (perfil sugerido con selector y duración por capa) |
| **Conexiones** | `/conexiones` | Administradores | Alta y edición por nombre lógico y ambiente: id de la conexión de Fabric o, en SharePoint, Key Vault y nombres de los secretos |
| **Orígenes** | `/origenes` | Administradores | Registro de abreviaturas (`SistemaOrigen`): alta, edición y activación. La abreviatura no se puede cambiar una vez creada |
| **Ambientes** | `/ambientes` | Administradores | Por ambiente (`Ambiente`): workspace donde está instalado el integrador y service principal de ejecución (Key Vault y nombres de los secretos). «Verificar» y «Aplicar» lanzan `pl_int_identidad` y muestran el resultado ([multiorigen.md](./multiorigen.md), sección 14.1). `/identidad` redirige acá |

**Experiencia de uso:**

- Resultados de acciones con *toasts*; confirmaciones con un modal propio (habilitar o quitar PROD, dar de baja).
- **Cargas en curso:** al lanzar «Cargar DEV» la app sigue el job de Fabric cada 20 s (`estadoCarga`), deshabilita otra carga de la misma tabla, avisa con un toast cuando termina y refresca la lista o la ficha. El seguimiento sobrevive a recargar la página (sesión del navegador, hasta 12 h).
- `BotonActualizar` en Monitoreo y en el historial (spinner, «Actualizado», «Falló»).
- Fechas y horas en 24 h, hora de Argentina. Botón primario neutro oscuro; el color de la marca queda para la identidad visual, y el rojo para los errores y las acciones destructivas.
- Reglas de diseño (nada apilado ni partido en dos líneas, tablas sin scroll horizontal, nombres cortos `origen.tabla`): ver el archivo de instrucciones de UI.

## 3. Modelo de datos (SQL Database de la app)

Fabric Apps no admite claves compuestas: cada entidad tiene un `id` (uuid) y la unicidad de negocio se resuelve con un campo `clave` único. Todas se replican en OneLake.

| Entidad | Campos principales | Unicidad |
|---|---|---|
| `Conexion` | `nombre_conexion`, `ambiente` (`DEV`/`PROD`), `id_conexion_fabric` (opcional), `tipo_origen`, `kv_url`, `secreto_client_id`, `secreto_client_secret`, `secreto_tenant` (solo nombres, para SharePoint), `descripcion`, `activo`, auditoría | `clave = nombre_conexion\|ambiente` |
| `SistemaOrigen` | `abreviatura` (snake_case), `nombre`, `descripcion`, `activo`, auditoría | `abreviatura` |
| `TablaIngesta` | `nombre`, `proyecto`, `origen`, `unidad_aplicativa` (informativo), `nombre_destino`, `tipo_origen`, `conector`, `tipo_carga`, `campos_claves`, `columna_desempate`, `filtro_destino`, `umbral_caida_volumen`, `columna_incremental`, `tipo_incremental`, `solape`, `perfil_computo`, `activo_dev`, `owner_id`, auditoría | `clave = origen\|nombre` |
| `OrigenBaseDatos` | `tabla_id`, `base`, `esquema`, `tabla`, `filtro_origen`, `usar_nolock`, `owner_id` | `tabla_id` (1:1) |
| `OrigenArchivo` | `tabla_id`, `contenedor`, `carpeta`, `patron_archivo`, `formato`, `delimitador`, `con_encabezado`, `hoja_excel`, `coleccion_json`, `owner_id` | `tabla_id` (1:1) |
| `HabilitacionProd` | `tabla_id`, `activo`, `habilitado_por`, `habilitado_en`, `comentario` | `tabla_id` |
| `Horario` | `tabla_id`, `ambiente`, `hora_minuto` (`HH:mm`), `activo`, `owner_id` | `clave = tabla_id\|ambiente\|hora_minuto` |
| `Ambiente` | `ambiente`, `workspace_id`, `nombre_workspace`, `nombre_sp`, `kv_url`, `secreto_client_id`, `secreto_client_secret`, `secreto_tenant` (solo nombres), resultado de la última acción de identidad (`ultima_accion`, `ultimo_job_id`, `ultimo_estado`, `ultimo_resultado`, `ultima_accion_por`, `ultima_accion_en`, `sp_object_id`), auditoría | `ambiente` |

- Reglas de cada campo: [contratos_integrador.md](./contratos_integrador.md), sección 2. Valores permitidos en `rayfin/data/dominios.ts` (`TIPOS_ORIGEN`, `TIPOS_ORIGEN_IMPLEMENTADOS`, `TIPOS_ORIGEN_SIN_PROBAR`, `TIPOS_ORIGEN_KEY_VAULT`, `FORMATOS_POR_TIPO`, …).
- `origen` es opcional en la base (por compatibilidad con filas anteriores al registro de orígenes), pero la app y el integrador lo exigen.
- La validación del formulario (`src/lib/reglas.ts`) replica la de `nb_int_utils`, incluida la regla de snake_case y la de `filtro_origen`.

## 4. Permisos (compilados y verificados)

| Entidad | Leer | Crear / modificar | Borrar |
|---|---|---|---|
| `Conexion` | Todos | Administradores | Administradores |
| `SistemaOrigen` | Todos | Administradores | Administradores |
| `TablaIngesta`, `OrigenBaseDatos`, `OrigenArchivo` | Todos | Dueño (`owner_id`) o administrador | Administradores |
| `Ambiente` | Todos | Administradores | Administradores |
| `HabilitacionProd` | Todos | Administradores | Administradores |
| `Horario` | Todos | Administradores y solo `ambiente = PROD` | Administradores, cualquier ambiente (la baja de una tabla borra también horarios de prueba de DEV) |
| Log, métricas y perfil sugerido (conectores `logdev` y `logprod`) | Todos | — (solo lectura) | — |

Las pantallas de administración también están protegidas en el ruteo (`SoloAdmin`).

## 5. Funciones (User Data Functions)

| Función | Quién | Qué hace |
|---|---|---|
| `lanzarCarga(tablaId, ambiente)` | DEV: dueño o administrador, tabla activa. PROD: administradores, tabla habilitada | Lanza `pl_int_orquestador` con `id_tablas = tablaId` y devuelve el id del job |
| `estadoCarga(jobInstanceId, ambiente)` | Todos | Estado del job de Fabric (para el seguimiento de cargas en curso) |
| `darDeBajaTabla(tablaId, borrarDatos)` | Administradores | Rechaza si la tabla está habilitada en PROD. Borra horarios, habilitación, extensión y la tabla; si se pide, también las carpetas de Bronze, staging y Silver en los lakehouses de DEV. El log no se toca |
| `sincronizarProgramacion()` | Administradores | Calcula las horas de los horarios PROD activos de tablas habilitadas (hasta 100) y lanza `pl_int_identidad` en modo `programar`: deja una sola programación diaria del orquestador de PROD a nombre del service principal (si no hay horas, la borra) |
| `obtenerProgramacion()` | Administradores | Horas que tiene hoy la programación de Fabric del orquestador de PROD |
| `ejecutarIdentidad(ambiente, modo)` | Administradores | Lanza `pl_int_identidad` en modo `verificar` o `aplicar` con el service principal del `Ambiente` y lo marca EN_CURSO |
| `estadoIdentidad(ambiente)` | Todos | Si la última acción terminó, guarda en `Ambiente` el resumen de la notebook (o el error) |
| `listarPerfiles()` | Todos | Environments `env_int_*` de DEV con la configuración publicada: pool, tamaño de nodo, cores y memoria por executor, máximo de executors |

Las funciones no tienen IDs fijos: leen el workspace del ambiente en `Ambiente` y buscan por nombre `pl_int_orquestador`, `pl_int_identidad`, `lh_bronze`, `lh_silver` y los environments `env_int_*`. Si el ambiente no está cargado o el integrador no está instalado ahí, responden con un error que lo dice. `listarPerfiles` y la baja con datos usan el workspace de DEV.

## 6. Cómo lo consume el integrador

1. Fabric replica automáticamente en OneLake la SQL Database de la app (las entidades quedan como `TablaIngestas`, `Conexions`, etc.).
2. `lh_int_control` de cada ambiente tiene shortcuts `app_tabla_ingesta`, `app_origen_base_datos`, `app_origen_archivo`, `app_conexion`, `app_horario` y `app_habilitacion_prod` a esa réplica.
3. `nb_int_utils` filtra por el ambiente de `vl_int_config`: en DEV, `activo_dev = true`; en PROD, una fila activa en `HabilitacionProd`. Conexiones y horarios: los del ambiente, activos.
4. El log y las tablas del integrador (`t_int_log_eventos`, `t_int_metricas_spark`, `t_int_perfil_sugerido`) se leen con los conectores `logdev` y `logprod` (SQL endpoint de `lh_int_control` de cada ambiente, configurados con `INT_LOG_DEV_*` e `INT_LOG_PROD_*`; con un solo workspace llevan los mismos valores). Las consultas del log filtran por la columna `ambiente`. Monitoreo muestra un selector DEV/PROD si los dos ambientes están cargados en **Ambientes**; el historial de una tabla junta los dos logs con el ambiente de cada corrida. Las métricas de Spark y el perfil sugerido se leen del ambiente base. Al cerrar cada orquestación el integrador refresca ese endpoint.
5. `SistemaOrigen` y `Ambiente` no se leen desde el integrador (`Ambiente` llega a `nb_int_identidad` por parámetros).
6. **Sin ambiente DEV** (instalación en un solo workspace): la app trabaja sobre PROD. Se ocultan Cargar DEV, Pausar y los estados de DEV; las tablas se dan de alta contra las conexiones de PROD y los administradores tienen **Cargar PROD**. Qué ambientes hay lo decide la página **Ambientes**.

**Dependencia:** el integrador de PROD lee su configuración desde el workspace donde está la app. Hay que dar permiso de lectura a la identidad con la que corran los pipelines de PROD y tratar los items de la app como críticos. Si la app no está disponible, las cargas siguen funcionando porque leen la réplica; lo único que se frena es el alta.

## 7. Consultas de monitoreo (sobre `t_int_log_eventos`)

| Indicador | Lógica |
|---|---|
| Resultado por tabla | Última ejecución (Bronze + Silver agrupados por `id_ejecucion`) |
| En curso o colgadas | `INICIO` sin `FIN` con el mismo `id_ejecucion` y `capa`; colgada si pasaron más de 60 min |
| Frescura | Tablas activas en DEV sin `FIN OK` de SILVER en las últimas 26 h |
| Errores | `FIN ERROR` con `codigo_error` y `mensaje_error` |
| Avisos | Eventos `AVISO`: `columnas_solo_bronze`, `tipos_a_revisar`, `tablas_omitidas` y `tablas_invalidas` (los ids de tabla se muestran con su nombre) |
| Reconciliación | `detalle.reconciliacion.diferencias` en los `FIN` de SILVER |
| Duración | `fecha_fin - fecha_inicio` por capa (promedio y máximo) |

## 8. Piloto: qué se verificó primero

| # | Verificación | Si falla | Resultado |
|---|---|---|---|
| 1 | La app distingue el perfil desarrollador del administrador | Restringir la app a administradores | **Parcial.** El administrador se reconoce por email y el backend permitió sus escrituras. **Falta probar con un usuario no administrador** |
| 2 | El conector lee `t_int_log_eventos` | Copiar o hacer un shortcut del log de PROD hacia el workspace de la app | **OK** con el conector `fabric-sqlanalytics`. Para leer un segundo log hay que agregar otro conector |
| 3 | La réplica en OneLake se puede usar desde un shortcut y refleja los cambios rápido | Que el integrador lea la SQL Database por JDBC | **OK**, menos de 3 minutos |
| 4 | La app puede lanzar `pl_int_orquestador` | Dejar esa acción fuera de la app | **OK**: «Cargar en DEV» lanzó el orquestador con `id_tablas` (0 diferencias) |
| 5 | Sin restricciones de red incompatibles | Translytical task flow + User Data Function | **OK** |

**Hallazgos:** el SQL endpoint sincroniza con demora (se resolvió refrescándolo al final de cada orquestación). El log guarda la hora de Argentina sin zona (D03); la app la reinterpreta como UTC−3 al mostrarla (`fechaLogAr`).

## 9. Implementación

### 9.1 Qué se despliega

Una instalación de la app por empresa. `rayfin up` crea estos items en el workspace y la carpeta de la instalación (la URL de la app la informa el primer despliegue y requiere login de Fabric):

| Item | Tipo |
|---|---|
| `app_int_integrador` | AppBackend (la app) |
| `app_int_integrador` | SQL Database (modelo de datos) y su SQL endpoint |
| `app_int_integrador_gql` | GraphQL API (generada) |
| `app_int_integrador` | User Data Functions (sección 5) |

**Configuración de la instalación** (`.env` de Rayfin, a partir de `instalacion.env.ejemplo`; detalle en el [README de la app](../app_integrador/README.md)):

| Variable | Uso |
|---|---|
| `INT_ADMIN_EMAILS` | Administradores (emails en minúscula, separados por coma). Se compilan en los permisos |
| `INT_LOG_DEV_WORKSPACE_ID`, `INT_LOG_DEV_SQL_ENDPOINT_ID`, `INT_LOG_PROD_WORKSPACE_ID`, `INT_LOG_PROD_SQL_ENDPOINT_ID` | Workspace y SQL endpoint de `lh_int_control` de cada ambiente, para Monitoreo y el historial. Con un solo workspace, los mismos valores en los dos |
| `INT_APP_URL` | URL pública de la app; se conoce después del primer despliegue y hace falta para el login |

**Identidad visual:** la marca (logo, colores, nombre) es configurable por instalación; ver el README de la app. Los errores siguen en el rojo estándar y «En curso» en celeste.

### 9.2 Diferencias con el diseño inicial

| Diseño | Implementado | Motivo |
|---|---|---|
| `tabla.activo_prod` | Entidad `HabilitacionProd` (una por tabla) | Un rol tiene un único conjunto de permisos por acción: no se puede dejar un campo editable solo para administradores dentro de la misma entidad |
| Unicidad compuesta | Campo `clave` único | El SDK no admite restricciones compuestas |
| Tabla `administrador` / grupo de Entra | Emails de `INT_ADMIN_EMAILS` (`.env` de la instalación), compilados en `rayfin/data/admins.ts` y en las funciones por `scripts/configurar-instalacion.mjs` | Las reglas solo comparan claims contra valores fijos. Cambiar un administrador requiere volver a desplegar |
| Unicidad por `proyecto\|base\|esquema\|tabla`; proyecto = esquema | `clave = origen\|nombre`; esquema = origen del registro `SistemaOrigen` | Estándar por capas |
| `base`, `esquema`, `tabla` en la tabla | Extensiones `OrigenBaseDatos` y `OrigenArchivo` | Multi-origen |
| Horarios por ambiente, cargados por desarrolladores | Solo PROD y solo administradores | DEV no tiene cargas automáticas |
| `id_conexion_fabric` obligatorio | Opcional; SharePoint guarda Key Vault y nombres de secretos | SharePoint se lee con notebook |
| IDs de workspace y pipelines fijos en las funciones | Entidad `Ambiente`, cargada desde la app; las funciones buscan los items por nombre | Instalación por empresa sin recompilar |
| `historial_cambio` y pantalla de auditoría | Pendiente | Hoy cada fila guarda `creado_por/en` y `modificado_por/en`. El historial completo requiere escribir por funciones para que no se pueda saltear |

### 9.3 Migraciones del modelo

- Un cambio de entidad que mueve columnas a otra entidad (por ejemplo, `base`, `esquema` y `tabla` a `OrigenBaseDatos`) requiere `--force`: respaldar las filas antes, recrearlas con el mismo id y probar una carga.
- El integrador lee la extensión por shortcut (join en `read_table_configs`; los ids se comparan en minúscula).
- **Lección:** si una migración de Rayfin falla a mitad de camino, puede dejar defaults en la base que después aparecen como *drift* y bloquean el próximo `rayfin up`. El reporte queda en `~/.rayfin/drift/`.

### 9.4 Programación

**Decisiones**

- Las cargas automáticas existen **solo en PROD**. En DEV las cargas son manuales («Cargar DEV») y el orquestador de DEV no tiene programación.
- Al agregar o quitar un horario, y al habilitar o quitar una tabla de PROD, la app llama a `sincronizarProgramacion`.
- La programación queda a nombre del **service principal** de PROD (`Ambiente`), porque una programación corre con su dueño. La crea `nb_int_identidad` en segundo plano.
- Las programaciones del orquestador de PROD las administra la app: si se agregan a mano en Fabric, la próxima sincronización las borra.

**Cómo filtra el orquestador**

- Fabric no puede pasar parámetros en una programación. El orquestador usa la hora del disparo (`TriggerTime` en hora de Argentina) como ventana y procesa solo las tablas con ese horario.
- En las corridas programadas, Fabric informa `pipeline().TriggerType = "1"`, sin la palabra «schedule». Por eso todo disparo que no sea manual se trata como programado y **siempre** filtra por horario (falla cerrado). Además, `nb_int_orquestacion` rechaza un disparo programado sin horario.
- El valor original queda en el log (`detalle.filtros.trigger_origen`).

**Hallazgo:** el Job Scheduler interpreta `startDateTime` y `endDateTime` en la zona `localTimeZoneId`, aunque la documentación dice UTC. La función los manda en hora de Argentina.

**Prueba:** se apuntó temporalmente el ambiente PROD de la app al orquestador de DEV. Habilitar una tabla en PROD y agregarle un horario creó la programación; la corrida se registró como `SCHEDULED`, con la ventana de ese horario, y procesó solo esa tabla (0 diferencias); quitar el horario borró la programación. Al terminar se revirtió todo.

**Mantenimiento:** `pl_int_mantenimiento` tiene una programación diaria a las 00:00, hora de Argentina, en cada ambiente, a nombre del service principal, con `dry_run = 0`.

### 9.5 Cómo trabajar con el código

Desde `app_integrador/` (instalación y variables: [README de la app](../app_integrador/README.md)):

| Tarea | Comando |
|---|---|
| Login | `npx rayfin login --tenant <tenant-id>` |
| Frontend local contra el backend de Fabric | `npm run dev` |
| Tests, tipos y lint | `npm test`, `npx tsc -b`, `npm run lint` |
| Validar sin desplegar | `npx rayfin up --dry-run` |
| Desplegar | `npm run desplegar` (genera los administradores y corre `rayfin up`) |
| Verificar | `npx rayfin up status` |

**Cuidado:** un cambio de entidad que borre columnas o tablas requiere `--force` y **pierde datos**. No usar sin respaldar toda la base y revisar el cambio.

## 10. Pendientes

1. Probar con un usuario desarrollador (no administrador) y compartir la app con los desarrolladores (permiso *Run and interact* sobre `app_int_integrador`).
2. **Vista previa de datos** antes de guardar una tabla.
3. Historial de cambios auditado (`historial_cambio`).
4. Extensión y formulario para REST cuando exista el extractor ([multiorigen.md](./multiorigen.md), sección 13).
