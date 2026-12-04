# Instalación del integrador — runbook

Guía para instalar o actualizar el integrador y su app en los workspaces de una empresa. El resumen está en el [README](../README.md#instalación); el detalle de identidades, en [multiorigen.md](./multiorigen.md), sección 14.

## 1. Escenarios

| Escenario | Qué se instala | Cuándo |
|---|---|---|
| **Un solo workspace** | Integrador como PROD y la app en el mismo workspace | Empresas chicas o primera etapa. La app oculta todo lo de DEV |
| **DEV y PROD** | Integrador en cada workspace; **una sola app**, en el de PROD, que administra los dos. Se instalan juntos, en una corrida | Cuando hay que probar tablas antes de producción |

Un workspace es un ambiente: el ambiente (`DEV` o `PROD`) queda en `vl_int_config` del workspace. Siempre hay una sola app por empresa.

## 2. Requisitos previos

Los prepara un administrador de Azure/Fabric **antes** de correr el instalador, porque requieren permisos que el instalador no debe tener. El instalador muestra esta misma lista, con el porqué de cada punto, en el paso **Requisitos**.

| # | Requisito | Detalle |
|---|---|---|
| 1 | Capacidad Fabric | Los workspaces asignados a una capacidad F. En F2 y F4 Fabric solo admite pools de 1 nodo: el integrador no crea pools propios y los tres perfiles de cómputo usan el Starter Pool, con poca concurrencia (las cargas en paralelo esperan su turno). Sirve para probar; para volumen, F32 o más |
| 2 | Usuario que instala | Rol **Admin** en cada workspace y Node.js 20 o más. Inicia sesión con `az login` o, si no hay sesión, en el navegador |
| 3 | Service principal (SP) | Una aplicación de Entra ID que publica y ejecuta los pipelines: las cargas no dependen de una persona. Rol **Contributor** en cada workspace. En el tenant, *Developer settings → "Service principals can call Fabric public APIs"* tiene que incluirlo (toda la organización o un grupo donde esté) |
| 4 | Secretos del SP en Key Vault | Client id, client secret y, opcionalmente, tenant. El usuario que instala necesita leerlos (rol *Key Vault Secrets User* o política de acceso *Get*); también la identidad que corre las notebooks si hay orígenes SharePoint |
| 5 | Identidad del workspace | *Workspace settings → Workspace identity → +*. Solo si alguna conexión la usa; el instalador le asigna Contributor si no tiene rol |
| 6 | Conexión `FabricDataPipelines` | La usa el orquestador para invocar subpipelines. Autenticación con la identidad del workspace o con el SP. Si la identidad del workspace da 401 "caller is not authenticated" en el tenant (pasó en el tenant de Pi, sin causa identificada), usar el SP |
| 7 | Conexión `Notebook` | Las notebooks corren con su identidad (opcional: sin ella corren como el SP). Identidad del workspace o SP, con *Allow Code-First Artifacts* habilitado |
| 8 | Conexiones de los orígenes | Una por origen y ambiente (SQL Server, PostgreSQL, ADLS, Blob, S3). SharePoint no usa conexión: lee los secretos de Key Vault |
| 9 | Permiso del SP en las conexiones | Permiso **User** en todas las conexiones anteriores (6, 7 y 8). Sin esto, los pipelines fallan al ejecutarse como el SP |

**Lo que el plan verifica antes de aplicar** (si el plan da OK, la instalación no debería fallar por estos motivos):

| Qué | Cómo |
|---|---|
| Lakehouses | Que los existentes tengan esquemas habilitados |
| Esquema de staging | Que no tenga tablas de otro proceso |
| Conexiones 6 y 7 | Que existan, que el SP tenga permiso User y **que funcionen**: un pipeline mínimo (`pl_int_verificar`, en `00_despliegue`) las usa de verdad, con una notebook de Python vacía y una invocación a un pipeline vacío |
| Service principal | Que sus secretos sean válidos y tenga rol en el workspace |
| Identidad del workspace | Que exista y tenga rol (si no, se le asigna Contributor); en DEV y PROD, que la de DEV pueda leer la app de PROD |
| Capacidad | En F2 y F4 no se crean pools propios (los perfiles usan el Starter Pool) |
| App | Que el paquete tenga los archivos que Rayfin exige, y si ya existe una app con ese nombre (de una instalación anterior, se adopta) |

Lo que el plan no puede anticipar: que Fabric reserve el nombre de una app borrada hace poco (409), cortes de la capacidad durante la instalación, y las conexiones de los orígenes (8), que se verifican al cargar la primera tabla y desde la app (**Ambientes → Verificar**).

## 3. Instalación

```bash
npx -y github:PiConsulting/integrador-fabric-v2
```

Solo requiere Node.js 20 o más. Se abre el navegador con el inicio de sesión (si no hay sesión de `az login`) y un formulario: el workspace, los lakehouses y las conexiones se eligen de listas. **Ver el plan** revisa el workspace sin cambiar nada (salvo subir `nb_int_deploy`) y muestra qué se crea, qué se actualiza y los conflictos; **Instalar** aplica, con el progreso por etapa. Dejar abierta la terminal hasta que termine.

Cada instalación guarda sus respuestas con un nombre (por ejemplo `empresa-prod`) en `~/.integrador-fabric/instalaciones/` (o en `instalaciones/` si se corre desde un clon con `npm run instalar`). Para actualizar se corre el mismo comando y se elige la instalación.

**Consola**, para automatizar: desde un clon, `npm run instalar:consola -- <nombre> [--plan] [--si] [--sin-app] [--prueba] [--reconfigurar] [--solo-prueba]`. Sale con código 2 si el plan tiene conflictos y 3 si quedó instalado pero la prueba de humo falló.

### 3.1 Un solo workspace

Una instalación con **Solo producción** e instalar la app **Sí**, sin workspace del otro ambiente.

### 3.2 DEV y PROD

Una instalación con **Desarrollo y producción**: se eligen los dos workspaces y todo se hace en una pasada.

1. **Plan** de los dos workspaces en paralelo, en una sola tabla con la columna Ambiente.
2. **Integrador** en PROD y en DEV, en paralelo.
3. **Identidad de DEV:** se le asigna rol **Viewer** en el workspace de PROD, porque el integrador de DEV lee las tablas de la base de la app de PROD. Con Viewer ve los items de PROD (también Silver); si eso no es aceptable, quitar el rol y dar permiso de lectura solo sobre la base de la app.
4. **App**, una vez, en PROD, con Monitoreo conectado al log de los dos.
5. **Enlace** de los dos integradores con la app y prueba de humo en cada uno.

Una instalación nueva de los dos tarda casi lo mismo que una de un solo workspace, porque lo que corre en Fabric va en paralelo. Las conexiones de DEV son las mismas de PROD salvo que se elijan otras.

> El modo de los dos ambientes se probó con la API de Fabric simulada, todavía no en un tenant real: verificar en el paso 4 que la app vea las corridas de DEV.

**Agregar DEV a una instalación de un solo workspace:** elegir la instalación, cambiar a **Desarrollo y producción**, elegir el workspace de DEV e instalar. PROD se actualiza y DEV se instala.

### 3.3 Qué responder

| Campo | Recomendación |
|---|---|
| Carpeta | `Integrador`. Lo nuevo va en subcarpetas `00_despliegue` … `06_app` |
| Lakehouses | Si ya existen se usan tal cual (tienen que tener esquemas). Si no, se crean. El formulario indica cuál es cada caso |
| Esquema de staging | `stg`. Si en un Bronze existente ya hay un esquema con ese nombre y tablas de otro proceso, el plan lo marca como conflicto |
| Conexiones | Las conexiones 6 y 7. El formulario muestra solo las del tipo correcto, primero las de identidad del workspace |
| Key Vault y secretos | URL del Key Vault y **nombres** de los secretos (nunca los valores) |
| Hora de mantenimiento | `00:00` (opciones avanzadas). Vacío = no se programa |
| Administradores de la app | Emails separados por coma; se propone el de quien instala |
| Marca | Opcional: nombre, logo, ícono, colores y fuente. Sin marca la app queda neutra |

## 4. Después de instalar

**Prueba de humo:** al final, el instalador corre el mantenimiento en simulación en cada workspace. Si falla, todo lo demás queda instalado y la pantalla dice "Instalado, pero la prueba de humo falló" con la causa (casi siempre una conexión o un permiso). Después de corregirla, **Repetir la prueba** la corre de nuevo sin reinstalar; también desde el formulario (**Repetir solo la prueba**, eligiendo la instalación) o en consola con `--solo-prueba`. A mano: correr `pl_int_mantenimiento` con `dry_run = 1`.

1. Abrir la app (la URL la muestra el instalador) con un usuario administrador.
2. **Ambientes:** el instalador ya los carga en la app (workspace y Key Vault con los nombres de los secretos del SP; con DEV y PROD, los dos). Apretar **Verificar** en cada uno para probar el SP. Si no pudo cargarlos, lo avisa y se completan a mano. Qué ambientes hay decide qué muestra la app: sin DEV, la app trabaja sobre PROD.
3. **Conexiones:** dar de alta el nombre lógico de cada origen con el id de la conexión de Fabric de cada ambiente.
4. **Primera tabla:** darla de alta, cargarla (Cargar DEV o, sin DEV, habilitarla en PROD y Cargar PROD) y revisar el historial y Monitoreo.
5. Compartir la app con los desarrolladores (permiso *Run and interact* sobre el item de la app).

## 5. Conflictos del plan

El plan no aplica nada si hay conflictos. Cada uno se resuelve así:

| Conflicto | Resolución |
|---|---|
| Lakehouse sin esquemas | No se pueden activar después. Usar otro nombre de lakehouse (se crea nuevo) |
| Esquema de staging con tablas de otro proceso | Elegir otro esquema de staging o marcar, en las opciones avanzadas, usarlo igual |
| Falta la conexión `FabricDataPipelines` | Crearla (requisito 6) y cargar su nombre |
| La conexión no existe o no hay permiso | Revisar el nombre exacto y que el usuario que instala tenga permiso sobre ella |
| El SP no tiene rol en el workspace | Darle Contributor (requisito 3) |
| El SP tiene rol Viewer | Subirlo a Contributor |
| El SP no tiene permiso en las conexiones | Darle permiso User (requisito 9) |
| Entra ID rechazó los secretos | Revisar los nombres de los secretos y que el secreto no haya vencido |

**Avisos** (no frenan la instalación): sin conexión `Notebook` (las notebooks corren como el SP), sin identidad del workspace, sin SP (los pipelines quedan a nombre de quien instala) o sin enlace con la app.

**Nombres reservados:** el integrador identifica sus items por nombre (`nb_int_*`, `pl_int_*`, `env_int_*`, `pool_int_*`, `vl_int_config`). Si ya existe un item con ese nombre, se actualiza. No usar esos prefijos para otros procesos.

## 6. Actualización

1. Correr `npx -y github:PiConsulting/integrador-fabric-v2` (trae la última versión) y elegir la instalación.
2. **Ver el plan** muestra qué cambia; **Instalar** actualiza notebooks, pipelines y la app sin tocar los datos ni la metadata. La prueba de humo es opcional en las actualizaciones.
3. Con DEV y PROD, actualizar primero DEV, probar y después PROD.

En consola, desde un clon: `--sin-app` (solo el integrador), `--prueba` (corre el mantenimiento en simulación), `--reconfigurar` (vuelve a preguntar los datos), `--si` (no pide confirmación).

**Publicar una versión nueva:** subir el número en `VERSION` y en `package.json`, hacer push y crear el release `vX.Y.Z` en GitHub. El instalador de esa versión despliega en Fabric el zip de su release.

## 7. Problemas conocidos

| Síntoma | Causa y solución |
|---|---|
| La app falla con *409 Conflict* | Fabric reserva un tiempo el nombre de una app borrada. Esperar o cambiar el nombre de la app |
| Ya existe una app con ese nombre, de una instalación anterior que falló | El instalador la adopta y la actualiza (el plan lo indica); no hace falta borrarla |
| El plan tarda más de lo estimado | La capacidad está ocupada (en F2 y F4, sobre todo con DEV y PROD en la misma capacidad, un plan espera al otro). Sigue en curso |
| `lh_int_control todavia no tiene SQL endpoint` | El endpoint se crea unos minutos después del lakehouse. Volver a correr |
| Las notebooks fallan con 403 al escribir | La identidad del workspace no tiene rol. El plan le asigna Contributor; si no pudo (requiere Admin), asignarlo a mano |
| El pipeline falla al invocar subpipelines o notebooks | El SP no tiene permiso User en las conexiones 6 o 7 |
| Una programación no corre | Las programaciones corren como su dueño. Desde la app, **Ambientes → Aplicar** las recrea a nombre del SP |
| Monitoreo no muestra el otro ambiente | La instalación no es de **Desarrollo y producción**, o falta cargar el ambiente en la página **Ambientes** de la app |

## 8. Desinstalar

No hay desinstalador: el instalador nunca borra. Para sacar el integrador de un workspace, borrar a mano, en este orden, la app (si está), los pipelines `pl_int_*`, las notebooks `nb_int_*`, los environments `env_int_*`, `vl_int_config`, los pools `pool_int_small` y `pool_int_large` (*Workspace settings → Spark*) y, si no se van a conservar los datos, los lakehouses creados por la instalación. Los pipelines van antes que las notebooks porque Fabric no deja borrar una notebook que un pipeline referencia.
