# integrador-fabric

Pipeline integrador de ingesta para Microsoft Fabric, guiado por metadata: lleva tablas y archivos de distintos orígenes a un lakehouse Bronze (histórico, tal cual llega) y de ahí a Silver (tipado, deduplicado y conciliado). Incluye una app para dar de alta tablas, lanzar cargas y monitorearlas.

- **Orígenes:** SQL Server, PostgreSQL, ADLS Gen2, Azure Blob, Amazon S3 (archivos JSON, CSV, Parquet) y SharePoint (CSV y Excel).
- **Calidad:** conciliación con tolerancia cero en cada capa, claves únicas, control de tipos y de columnas, log de cada corrida.
- **Operación:** carga incremental con marca de agua, perfiles de cómputo, mantenimiento diario y ejecución con identidades de servicio (sin depender de usuarios).

| Carpeta | Contenido |
|---|---|
| [`docs/`](./docs) | Instalación ([instalacion.md](./docs/instalacion.md)), diseño multiorigen ([multiorigen.md](./docs/multiorigen.md)), contratos ([contratos_integrador.md](./docs/contratos_integrador.md)), diseño de la app ([app_integrador_diseno.md](./docs/app_integrador_diseno.md)) y diagrama del flujo ([flujo_integrador.html](./docs/flujo_integrador.html)) presentación del producto ([landing/index.html](./docs/landing/index.html)) y seguimiento de seguridad ([seguridad.md](./docs/seguridad.md)) |
| [`integrador/`](./integrador) | Notebooks y pipelines del integrador, y scripts para publicarlos en Fabric |
| [`app_integrador/`](./app_integrador) | Fabric App (Rayfin): alta de tablas para desarrolladores, monitoreo y administración |

## Integrador (`integrador/`)

- `notebooks/*.py`: fuente de cada notebook. Las celdas se separan con `# CELL`, y la celda de parámetros con `# CELL PARAMETERS`. Lo que depende del workspace se escribe como `{{id:<Tipo>:<nombre>}}` y `deploy.py` lo reemplaza por el id del item.
- `build_pipelines.py`: genera y publica los pipelines `pl_int_*` como el service principal del ambiente ([multiorigen.md](./docs/multiorigen.md), sección 14). Con `INT_SP_KV=""` publica con la sesión de az del usuario.
- `deploy.py <notebook> [...]`: crea o actualiza notebooks en Fabric. Ejemplo: `python deploy.py nb_int_utils`.
- `fab.py`, `jobs.py`: helpers de la API REST de Fabric. Resuelven items, carpetas y conexiones por nombre.
- `ambientes/<nombre>.json`: workspace, carpeta, nombres de las conexiones y del service principal (Key Vault y nombres de los secretos). Se elige con `INT_AMBIENTE=<nombre>`. Solo se versiona `ejemplo.json`.

Los scripts se ejecutan desde `integrador/`, con una sesión de Azure CLI que tenga acceso al workspace.

## App (`app_integrador/`)

Instalación, marca configurable por empresa y comandos: [README de la app](./app_integrador/README.md).

## Instalación

Un solo comando instala o actualiza el integrador y su app en un workspace de Fabric. Solo hace falta [Node.js](https://nodejs.org) 20 o más; no hace falta clonar el repositorio:

```bash
npx -y github:PiConsulting/integrador-fabric-v2
```

Se abre el navegador: primero el inicio de sesión (si no hay una sesión de `az login`), después las etapas **Requisitos → Configuración → Revisión → Instalación**: la lista de lo que tiene que estar preparado, un formulario con desplegables para el workspace, los lakehouses y las conexiones, la revisión contra el workspace y el progreso de la instalación. Se puede instalar solo producción, solo desarrollo, o **desarrollo y producción juntos** en una corrida (cada uno en su workspace, con una sola app en producción). Para una versión fija: `npx -y github:PiConsulting/integrador-fabric-v2#v0.3.9`. Desde un clon del repo es lo mismo con `npm install` y `npm run instalar`; para automatizar existe la versión de consola, `npm run instalar:consola -- <nombre> [--plan] [--si]`.

**Requisitos:** un usuario con rol Admin en el workspace. Antes, el equipo del cliente tiene que preparar lo que requiere permisos que el instalador no debe tener. **El instalador no crea conexiones, service principals ni secretos:** los elige de los que ya existen y prueba que funcionen.

- el **service principal** que publica y ejecuta los pipelines, con sus secretos en un Key Vault (el usuario que instala los lee), habilitado en el tenant para la API de Fabric y Contributor de los workspaces;
- las dos **conexiones** de Fabric, `FabricDataPipelines` y `Notebook`, autenticadas con el service principal (recomendado), y las de los orígenes. El SP necesita permiso *User* en todas;
- la **identidad del workspace** (workspace identity), solo si alguna conexión la usa, y su acceso de lectura al Key Vault si se usan orígenes con secretos (SharePoint).

**Qué hace:**

1. **Revisión:** sube `nb_int_deploy` al workspace, la corre sin cambiar nada (crear, actualizar, usar existente o conflicto) y prueba las conexiones de verdad. Si hay conflictos se detiene.
2. Con tu confirmación, la corre en modo aplicar. Nunca borra, mueve ni pisa nada ajeno; los lakehouses existentes se usan tal cual (necesitan esquemas habilitados) y lo nuevo va ordenado en subcarpetas (`00_despliegue` … `06_app`).
3. Despliega la app desde una copia propia de la instalación (`instalaciones/<nombre>/app/`), con sus administradores y su marca, y la enlaza con el integrador.
4. Corre el mantenimiento en simulación como prueba.

**Tiempos:** con los requisitos listos, de 1 a 2 horas hasta tener la primera tabla cargada. Medido en F32: instalación nueva completa, unos 19 minutos (unos 9 son los dos despliegues de la app); actualización con app, unos 10 minutos. Preparar los requisitos lleva alrededor de una hora de trabajo, más lo que demoren las aprobaciones internas.

**Nombre de la app:** si se borra una app, Fabric reserva su nombre por un tiempo y un despliegue con el mismo nombre falla con *409 Conflict*. Esperar o elegir otro nombre (`app.nombre_item`).

La configuración de cada instalación queda en `instalaciones/<nombre>/instalacion.json` si se corre desde un clon, o en `~/.integrador-fabric/instalaciones/` con `npx` (no se versiona). Para actualizar, se corre el mismo comando y se elige la instalación. `nb_int_deploy` también se puede usar sola, importándola en el workspace, si no se quiere la app.

**Etapas y tiempos, paso a paso, requisitos previos detallados, instalación con DEV y PROD, conflictos y actualización:** [docs/instalacion.md](./docs/instalacion.md).

## Datos de cada instalación

Lo propio de cada empresa no se versiona: `integrador/ambientes/<nombre>.json`, el `.env` de Rayfin de la app (administradores, log, URL y marca) y, si hace falta, una carpeta local `instalaciones/` para su documentación y su logo.
