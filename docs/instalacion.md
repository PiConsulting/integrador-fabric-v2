# Instalación del integrador — runbook

Guía para instalar o actualizar el integrador y su app en los workspaces de una empresa. El resumen está en el [README](../README.md#instalación); el detalle de identidades, en [multiorigen.md](./multiorigen.md), sección 14.

## 1. Escenarios

| Escenario | Qué se instala | Cuándo |
|---|---|---|
| **Un solo workspace** | Integrador como PROD y la app en el mismo workspace | Empresas chicas o primera etapa. La app oculta todo lo de DEV |
| **DEV y PROD** | Integrador en cada workspace; **una sola app**, en el de PROD, que administra los dos | Cuando hay que probar tablas antes de producción |

Un workspace es un ambiente: el ambiente (`DEV` o `PROD`) queda en `vl_int_config` del workspace. Siempre hay una sola app por empresa.

## 2. Requisitos previos

Los prepara un administrador de Azure/Fabric **antes** de correr el instalador, porque requieren permisos que el instalador no debe tener.

| # | Requisito | Detalle |
|---|---|---|
| 1 | Capacidad Fabric | Los workspaces asignados a una capacidad F (F2 alcanza para probar; F32 o más para volumen) |
| 2 | Usuario que instala | Rol **Admin** en cada workspace, Node.js 20 o más y `az login` (o el navegador) |
| 3 | Service principal (SP) | Una aplicación de Entra ID que publica y ejecuta los pipelines. Rol **Contributor** en cada workspace. Si el tenant restringe las APIs de Fabric a un grupo de seguridad, el SP tiene que estar en ese grupo |
| 4 | Secretos del SP en Key Vault | Client id, client secret y, opcionalmente, tenant. El usuario que instala y la identidad del workspace necesitan leerlos (rol *Key Vault Secrets User* o política de acceso *Get*) |
| 5 | Identidad del workspace | *Workspace settings → Workspace identity → +*. El instalador le asigna Contributor si no tiene rol |
| 6 | Conexión `FabricDataPipelines` | Autenticación con la identidad del workspace. La usa el orquestador para invocar subpipelines |
| 7 | Conexión `Notebook` | Autenticación con la identidad del workspace. Las notebooks corren con esa identidad (opcional, pero recomendada) |
| 8 | Conexiones de los orígenes | Una por origen y ambiente (SQL Server, PostgreSQL, ADLS, Blob, S3). SharePoint no usa conexión: lee los secretos de Key Vault |
| 9 | Permiso del SP en las conexiones | Permiso **User** en todas las conexiones anteriores (6, 7 y 8). Sin esto, los pipelines fallan al ejecutarse como el SP |

Lo que el plan verifica solo: lakehouses con esquemas, conexiones 6 y 7, rol del SP y de la identidad del workspace, permiso del SP en las conexiones 6 y 7, y el esquema de staging. Las conexiones de los orígenes (8) se verifican al cargar la primera tabla y desde la app (**Ambientes → Verificar**).

## 3. Instalación

### 3.1 Un solo workspace

```bash
npm install
npm run instalar -- <empresa> --plan    # revisa el plan sin tocar nada
npm run instalar -- <empresa>           # instala; pide confirmación antes de aplicar
```

La primera vez pregunta los datos y los guarda en `instalaciones/<empresa>/instalacion.json` (no se versiona). Respuestas para este escenario: ambiente `PROD`, instalar la app `s`, sin workspace del otro ambiente.

### 3.2 DEV y PROD

El orden importa: el integrador de DEV lee las tablas de la base de la app, que vive en PROD.

1. **PROD, con la app:** `npm run instalar -- <empresa>-prod`. Ambiente `PROD`, instalar la app `s`. Si DEV todavía no existe, dejar vacío el workspace del otro ambiente.
2. **DEV, sin app:** `npm run instalar -- <empresa>-dev`. Ambiente `DEV`, instalar la app `n` y, como workspace de la app, el de PROD. El instalador crea los shortcuts `app_*` de DEV hacia la base de la app de PROD. La identidad del workspace de DEV necesita leer esa base: rol **Viewer** en el workspace de PROD o permiso de lectura sobre la base de la app.
3. **PROD otra vez, para ver el log de DEV:** `npm run instalar -- <empresa>-prod --reconfigurar` y cargar el workspace de DEV como workspace del otro ambiente. Es una actualización (unos 10 minutos).

> El enlace de DEV con una app de otro workspace todavía no se probó de punta a punta: verificar en el paso 4 que la app vea las corridas de DEV.

### 3.3 Qué responde cada pregunta

| Pregunta | Recomendación |
|---|---|
| Carpeta | `Integrador`. Lo nuevo va en subcarpetas `00_despliegue` … `06_app` |
| Lakehouses | Si ya existen se usan tal cual (tienen que tener esquemas). Si no, se crean |
| Esquema de staging | `stg`. Si en un Bronze existente ya hay un esquema con ese nombre y tablas de otro proceso, el plan lo marca como conflicto |
| Conexiones | Nombres exactos de las conexiones 6 y 7 |
| Key Vault y secretos | URL del Key Vault y **nombres** de los secretos (nunca los valores) |
| Hora de mantenimiento | `00:00`. Vacío = no se programa |
| Administradores de la app | Emails en minúscula, separados por coma |
| Marca | Opcional: nombre, logo, ícono, colores y fuente. Sin marca la app queda neutra |

## 4. Después de instalar

1. Abrir la app (la URL la muestra el instalador) con un usuario administrador.
2. **Ambientes:** completar cada ambiente (workspace y Key Vault con los nombres de los secretos del SP) y apretar **Verificar**. Con DEV y PROD, cargar los dos. Qué ambientes hay decide qué muestra la app: sin DEV, la app trabaja sobre PROD.
3. **Conexiones:** dar de alta el nombre lógico de cada origen con el id de la conexión de Fabric de cada ambiente.
4. **Primera tabla:** darla de alta, cargarla (Cargar DEV o, sin DEV, habilitarla en PROD y Cargar PROD) y revisar el historial y Monitoreo.
5. Compartir la app con los desarrolladores (permiso *Run and interact* sobre el item de la app).

## 5. Conflictos del plan

El plan no aplica nada si hay conflictos. Cada uno se resuelve así:

| Conflicto | Resolución |
|---|---|
| Lakehouse sin esquemas | No se pueden activar después. Usar otro nombre de lakehouse (se crea nuevo) |
| Esquema de staging con tablas de otro proceso | Elegir otro `schema_staging` o confirmarlo con `permitir_staging_con_tablas = 1` en `instalacion.json` |
| Falta la conexión `FabricDataPipelines` | Crearla (requisito 6) y cargar su nombre |
| La conexión no existe o no hay permiso | Revisar el nombre exacto y que el usuario que instala tenga permiso sobre ella |
| El SP no tiene rol en el workspace | Darle Contributor (requisito 3) |
| El SP tiene rol Viewer | Subirlo a Contributor |
| El SP no tiene permiso en las conexiones | Darle permiso User (requisito 9) |
| Entra ID rechazó los secretos | Revisar los nombres de los secretos y que el secreto no haya vencido |

**Avisos** (no frenan la instalación): sin conexión `Notebook` (las notebooks corren como el SP), sin identidad del workspace, sin SP (los pipelines quedan a nombre de quien instala) o sin enlace con la app.

**Nombres reservados:** el integrador identifica sus items por nombre (`nb_int_*`, `pl_int_*`, `env_int_*`, `pool_int_*`, `vl_int_config`). Si ya existe un item con ese nombre, se actualiza. No usar esos prefijos para otros procesos.

## 6. Actualización

1. Bajar la versión nueva del repositorio (o dejar que el instalador use el release `v<VERSION>`).
2. `npm run instalar -- <empresa> --plan` para ver qué cambia.
3. `npm run instalar -- <empresa>`. Actualiza notebooks, pipelines y la app sin tocar los datos ni la metadata. Con DEV y PROD, actualizar primero DEV, probar y después PROD.

Banderas útiles: `--sin-app` (solo el integrador), `--prueba` (corre el mantenimiento en simulación), `--reconfigurar` (vuelve a preguntar los datos), `--si` (no pide confirmación).

## 7. Problemas conocidos

| Síntoma | Causa y solución |
|---|---|
| La app falla con *409 Conflict* | Fabric reserva un tiempo el nombre de una app borrada. Esperar o cambiar `app.nombre_item` |
| `lh_int_control todavia no tiene SQL endpoint` | El endpoint se crea unos minutos después del lakehouse. Volver a correr |
| Las notebooks fallan con 403 al escribir | La identidad del workspace no tiene rol. El plan le asigna Contributor; si no pudo (requiere Admin), asignarlo a mano |
| El pipeline falla al invocar subpipelines o notebooks | El SP no tiene permiso User en las conexiones 6 o 7 |
| Una programación no corre | Las programaciones corren como su dueño. Desde la app, **Ambientes → Aplicar** las recrea a nombre del SP |
| Monitoreo no muestra el otro ambiente | Falta el workspace del otro ambiente en la instalación de PROD (paso 3 de 3.2) o falta cargar el ambiente en **Ambientes** |

## 8. Desinstalar

No hay desinstalador: el instalador nunca borra. Para sacar el integrador de un workspace, borrar a mano, en este orden, la app (si está), los pipelines `pl_int_*`, las notebooks `nb_int_*`, los environments `env_int_*`, `vl_int_config`, los pools `pool_int_small` y `pool_int_large` (*Workspace settings → Spark*) y, si no se van a conservar los datos, los lakehouses creados por la instalación. Los pipelines van antes que las notebooks porque Fabric no deja borrar una notebook que un pipeline referencia.
