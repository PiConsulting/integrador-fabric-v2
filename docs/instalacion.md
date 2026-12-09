# Instalación del integrador — runbook

Guía para instalar o actualizar el integrador y su app en los workspaces de una empresa. El resumen está en el [README](../README.md#instalación); el detalle de identidades, en [multiorigen.md](./multiorigen.md), sección 14.

## 1. Escenarios

| Escenario | Qué se instala | Cuándo |
|---|---|---|
| **Un solo workspace** | Integrador como PROD y la app en el mismo workspace | Empresas chicas o primera etapa. La app oculta todo lo de DEV |
| **DEV y PROD** | Integrador en cada workspace; **una sola app**, en el de PROD, que administra los dos. Se instalan juntos, en una corrida | Cuando hay que probar tablas antes de producción |

Un workspace es un ambiente: el ambiente (`DEV` o `PROD`) queda en `vl_int_config` del workspace. Siempre hay una sola app por empresa.

## 2. Etapas y tiempos

| Etapa | Quién | Qué se hace | Tiempo |
|---|---|---|---|
| **1. Requisitos** | Equipo del cliente (admins de Fabric y Azure) | Prepara lo de la sección 3: capacidad, service principal, Key Vault y las dos conexiones | ~1 h de trabajo. Si la empresa pide aprobaciones (crear el SP, cambiar la opción del tenant), puede llevar días: conviene empezar antes |
| **2. Configuración** | Quien instala | Completa el formulario (sección 4.3): ambiente, workspaces, lakehouses, conexiones, Key Vault, administradores y marca de la app | 10 min |
| **3. Revisión** | El instalador | Compara la configuración con el workspace sin cambiar nada y **prueba de verdad** las conexiones y el SP. Si hay conflictos, se detiene y dice cómo resolverlos (sección 6) | 3 a 5 min en F32; hasta 10 en F2 con DEV y PROD |
| **4. Instalación** | El instalador | Publica el integrador, despliega la app, la enlaza, carga los ambientes y corre la prueba final | ~20 min en F32 (~10 en una actualización); más en F2 |

**En resumen:** con los requisitos listos, instalar y dejar la primera tabla cargada lleva **de 1 a 2 horas**. Los problemas más comunes están en la sección 8; casi todos los detecta la revisión antes de instalar.

## 3. Requisitos previos

Los prepara el equipo del cliente **antes** de correr el instalador, porque requieren permisos que el instalador no debe tener. El instalador muestra esta misma lista, agrupada igual y con el porqué de cada punto, en el paso **Requisitos**.

> **El instalador no crea conexiones, service principals ni secretos.** Tienen que existir antes. En la configuración las conexiones se eligen de una lista de las que ya hay en Fabric; la revisión prueba que funcionen y quedan guardadas para el integrador.

**Capacidad y workspaces** (admin de Fabric)

| # | Requisito | Detalle |
|---|---|---|
| 1 | Capacidad Fabric | Los workspaces asignados a una capacidad F, uno por ambiente. En F2 y F4 Fabric solo admite pools de 1 nodo: el integrador no crea pools propios y los tres perfiles de cómputo usan el Starter Pool, con poca concurrencia (las cargas en paralelo esperan su turno). Sirve para probar; para volumen, F32 o más |
| 2 | Usuario que instala | Rol **Admin** en cada workspace y Node.js 20 o más. Inicia sesión con `az login` o, si no hay sesión, en el navegador |

**Service principal (SP)** (admin de Azure para crearlo y guardar los secretos; admin de Fabric para los permisos)

| # | Requisito | Detalle |
|---|---|---|
| 3 | App registration | Una aplicación de Entra ID con un client secret (anotar cuándo vence). Publica y ejecuta los pipelines y autentica las conexiones: las cargas no dependen de una persona |
| 4 | Secretos en Key Vault | Client id, client secret y, opcionalmente, tenant. El usuario que instala necesita leerlos (rol *Key Vault Secrets User* o política de acceso *Get*); también la identidad que corre las notebooks si hay orígenes SharePoint |
| 5 | Opción del tenant | *Admin portal → Tenant settings → Developer settings → "Service principals can call Fabric public APIs"*: habilitada para toda la organización o para un grupo que incluya al SP |
| 6 | Rol en los workspaces | **Contributor** (o más) en cada workspace |

**Conexiones de Fabric** (admin de Fabric, en *Settings → Manage connections and gateways*)

| # | Requisito | Detalle |
|---|---|---|
| 7 | Conexión `FabricDataPipelines` | La usa el orquestador para invocar los subpipelines. **Autenticada con el SP** (recomendado). La identidad del workspace también es válida, pero en algunos tenants da 401 "caller is not authenticated" (pasó en el tenant de Pi, sin causa identificada) |
| 8 | Conexión `Notebook` | Las notebooks del integrador corren con su identidad. **Autenticada con el SP** (recomendado), con *Allow Code-First Artifacts* habilitado |
| 9 | Conexiones de los orígenes | Una por origen y ambiente (SQL Server, PostgreSQL, ADLS, Blob, S3). Se pueden crear después de instalar. SharePoint no usa conexión: lee los secretos de Key Vault |
| 10 | Permiso del SP en las conexiones | Permiso **User** en todas (7, 8 y 9). Sin esto, los pipelines fallan al ejecutarse como el SP |
| 11 | Identidad del workspace (opcional) | *Workspace settings → Workspace identity → +*. Solo si alguna conexión la usa; el instalador le asigna Contributor si no tiene rol |

**Lo que la revisión verifica antes de instalar** (si la revisión da OK, la instalación no debería fallar por estos motivos):

| Qué | Cómo |
|---|---|
| Lakehouses | Que los existentes tengan esquemas habilitados |
| Esquema de staging | Que no tenga tablas de otro proceso |
| Conexiones 7 y 8 | Que existan, que el SP tenga permiso User y **que funcionen**: un pipeline mínimo (`pl_int_verificar`, en `00_despliegue`) las usa de verdad, con una notebook de Python vacía y una invocación a un pipeline vacío |
| Service principal | Que sus secretos sean válidos y tenga rol en el workspace |
| Identidad del workspace | Que exista y tenga rol (si no, se le asigna Contributor); en DEV y PROD, que la de DEV pueda leer la app de PROD |
| Capacidad | En F2 y F4 no se crean pools propios (los perfiles usan el Starter Pool) |
| App | Que el paquete tenga los archivos que Rayfin exige, y si ya existe una app con ese nombre (de una instalación anterior, se adopta) |

Lo que la revisión no puede anticipar: que Fabric reserve el nombre de una app borrada hace poco (409), cortes de la capacidad durante la instalación, y las conexiones de los orígenes (9), que se verifican al cargar la primera tabla y desde la app (**Ambientes → Verificar**).

## 4. Instalación

```bash
npx -y github:PiConsulting/integrador-fabric-v2
```

Solo requiere Node.js 20 o más. Se abre el navegador con el inicio de sesión (si no hay sesión de `az login`), la lista de **Requisitos** y el formulario de **Configuración**: el workspace, los lakehouses y las conexiones se eligen de listas. **Revisar** compara con el workspace sin cambiar nada (salvo subir `nb_int_deploy`) y muestra qué se crea, qué se actualiza y los conflictos; **Instalar** aplica, con el progreso por etapa. Dejar abierta la terminal hasta que termine.
Cada instalación guarda sus respuestas con un nombre (por ejemplo `empresa-prod`) en `~/.integrador-fabric/instalaciones/` (o en `instalaciones/` si se corre desde un clon con `npm run instalar`). Para actualizar se corre el mismo comando y se elige la instalación.

**Consola**, para automatizar: desde un clon, `npm run instalar:consola -- <nombre> [--plan] [--si] [--sin-app] [--prueba] [--reconfigurar] [--solo-prueba]`. `--plan` corre solo la revisión. Sale con código 2 si la revisión tiene conflictos y 3 si quedó instalado pero la prueba de humo falló.

### 4.1 Un solo workspace

Una instalación con **Solo producción** e instalar la app **Sí**, sin workspace del otro ambiente.

### 4.2 DEV y PROD

Una instalación con **Desarrollo y producción**: se eligen los dos workspaces y todo se hace en una pasada.

1. **Revisión** de los dos workspaces en paralelo, en una sola tabla con la columna Ambiente.
2. **Integrador** en PROD y en DEV, en paralelo.
3. **Identidad de DEV:** se le asigna rol **Viewer** en el workspace de PROD, porque el integrador de DEV lee las tablas de la base de la app de PROD. Con Viewer ve los items de PROD (también Silver); si eso no es aceptable, quitar el rol y dar permiso de lectura solo sobre la base de la app.
4. **App**, una vez, en PROD, con Monitoreo conectado al log de los dos.
5. **Enlace** de los dos integradores con la app y prueba de humo en cada uno.

Una instalación nueva de los dos tarda casi lo mismo que una de un solo workspace, porque lo que corre en Fabric va en paralelo. Las conexiones de DEV son las mismas de PROD salvo que se elijan otras.

> El modo de los dos ambientes se probó con la API de Fabric simulada, todavía no en un tenant real: verificar en el paso 4 que la app vea las corridas de DEV.

**Agregar DEV a una instalación de un solo workspace:** elegir la instalación, cambiar a **Desarrollo y producción**, elegir el workspace de DEV e instalar. PROD se actualiza y DEV se instala.

### 4.3 Qué completar en la configuración

| Campo | Recomendación |
|---|---|
| Carpeta | `Integrador`. Lo nuevo va en subcarpetas `00_despliegue` … `06_app` |
| Lakehouses | Si ya existen se usan tal cual (tienen que tener esquemas). Si no, se crean. El formulario indica cuál es cada caso |
| Esquema de staging | `stg`. Si en un Bronze existente ya hay un esquema con ese nombre y tablas de otro proceso, la revisión lo marca como conflicto |
| Conexiones | Las conexiones 7 y 8 (obligatorias), que ya tienen que existir. El formulario muestra solo las del tipo correcto |
| Key Vault y secretos | URL del Key Vault y **nombres** de los secretos (nunca los valores) |
| Hora de mantenimiento | `00:00` (opciones avanzadas). Vacío = no se programa |
| Administradores de la app | Emails separados por coma; se propone el de quien instala |
| Marca | Opcional: nombre, logo, ícono, colores y fuente. Sin marca la app queda neutra |

## 5. Después de instalar

**Prueba de humo:** al final, el instalador corre el mantenimiento en simulación en cada workspace. Si falla, todo lo demás queda instalado y la pantalla dice "Instalado, pero la prueba de humo falló" con la causa (casi siempre una conexión o un permiso). Después de corregirla, **Repetir la prueba** la corre de nuevo sin reinstalar; también desde el formulario (**Repetir solo la prueba**, eligiendo la instalación) o en consola con `--solo-prueba`. A mano: correr `pl_int_mantenimiento` con `dry_run = 1`.

1. Abrir la app (la URL la muestra el instalador) con un usuario administrador.
2. **Ambientes:** el instalador ya los carga en la app (workspace y Key Vault con los nombres de los secretos del SP; con DEV y PROD, los dos). Apretar **Verificar** en cada uno para probar el SP. Si no pudo cargarlos, lo avisa y se completan a mano. Qué ambientes hay decide qué muestra la app: sin DEV, la app trabaja sobre PROD.
3. **Conexiones:** dar de alta el nombre lógico de cada origen con el id de la conexión de Fabric de cada ambiente.
4. **Primera tabla:** darla de alta, cargarla (Cargar DEV o, sin DEV, habilitarla en PROD y Cargar PROD) y revisar el historial y Monitoreo.
5. Compartir la app con los desarrolladores (permiso *Run and interact* sobre el item de la app).

## 6. Conflictos de la revisión

La revisión no aplica nada y, si hay conflictos, no deja instalar. Cada uno se resuelve así:

| Conflicto | Resolución |
|---|---|
| Lakehouse sin esquemas | No se pueden activar después. Usar otro nombre de lakehouse (se crea nuevo) |
| Esquema de staging con tablas de otro proceso | Elegir otro esquema de staging o marcar, en las opciones avanzadas, usarlo igual |
| Falta la conexión `FabricDataPipelines` o `Notebook` | Crearla en Fabric (requisitos 7 y 8) y elegirla en la configuración |
| La conexión no existe o no hay permiso | Revisar el nombre exacto y que el usuario que instala tenga permiso sobre ella |
| El SP no tiene rol en el workspace | Darle Contributor (requisito 6) |
| El SP tiene rol Viewer | Subirlo a Contributor |
| El SP no tiene permiso en las conexiones | Darle permiso User (requisito 10) |
| Entra ID rechazó los secretos | Revisar los nombres de los secretos y que el secreto no haya vencido |

**Avisos** (no frenan la instalación): sin identidad del workspace, sin SP (los pipelines quedan a nombre de quien instala) o sin enlace con la app.

**Nombres reservados:** el integrador identifica sus items por nombre (`nb_int_*`, `pl_int_*`, `env_int_*`, `pool_int_*`, `vl_int_config`). Si ya existe un item con ese nombre, se actualiza. No usar esos prefijos para otros procesos.

## 7. Actualización

1. Correr `npx -y github:PiConsulting/integrador-fabric-v2` (trae la última versión) y elegir la instalación.
2. **Revisar** muestra qué cambia; **Instalar** actualiza notebooks, pipelines y la app sin tocar los datos ni la metadata. La prueba de humo es opcional en las actualizaciones.
3. Con DEV y PROD, actualizar primero DEV, probar y después PROD.

En consola, desde un clon: `--sin-app` (solo el integrador), `--prueba` (corre el mantenimiento en simulación), `--reconfigurar` (vuelve a preguntar los datos), `--si` (no pide confirmación).

**Publicar una versión nueva:** subir el número en `VERSION` y en `package.json`, hacer push y crear el release `vX.Y.Z` en GitHub. El instalador de esa versión despliega en Fabric el zip de su release.

## 8. Problemas conocidos

| Síntoma | Causa y solución |
|---|---|
| La app falla con *409 Conflict* | Fabric reserva un tiempo el nombre de una app borrada. Esperar o cambiar el nombre de la app |
| Ya existe una app con ese nombre, de una instalación anterior que falló | El instalador la adopta y la actualiza (la revisión lo indica); no hace falta borrarla |
| La revisión tarda más de lo estimado | La capacidad está ocupada (en F2 y F4, sobre todo con DEV y PROD en la misma capacidad, una revisión espera a la otra). Sigue en curso |
| `lh_int_control todavia no tiene SQL endpoint` | El endpoint se crea unos minutos después del lakehouse. Volver a correr |
| Las notebooks fallan con 403 al escribir | La identidad del workspace no tiene rol. La revisión le asigna Contributor; si no pudo (requiere Admin), asignarlo a mano |
| El pipeline falla al invocar subpipelines o notebooks | El SP no tiene permiso User en las conexiones 7 u 8 |
| La revisión marca 401 *caller is not authenticated* en una conexión | La conexión usa la identidad del workspace y el tenant no la acepta. Crear la conexión autenticada con el SP, elegirla y revisar de nuevo |
| La revisión no encuentra una conexión | No existe, tiene otro tipo o quien instala no tiene permiso sobre ella. El instalador no la crea: crearla en Fabric |
| Una programación no corre | Las programaciones corren como su dueño. Desde la app, **Ambientes → Aplicar** las recrea a nombre del SP |
| Monitoreo no muestra el otro ambiente | La instalación no es de **Desarrollo y producción**, o falta cargar el ambiente en la página **Ambientes** de la app |

## 9. Desinstalar

No hay desinstalador: el instalador nunca borra. Para sacar el integrador de un workspace, borrar a mano, en este orden, la app (si está), los pipelines `pl_int_*`, las notebooks `nb_int_*`, los environments `env_int_*`, `vl_int_config`, los pools `pool_int_small` y `pool_int_large` (*Workspace settings → Spark*) y, si no se van a conservar los datos, los lakehouses creados por la instalación. Los pipelines van antes que las notebooks porque Fabric no deja borrar una notebook que un pipeline referencia.
