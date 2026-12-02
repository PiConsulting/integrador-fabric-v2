# integrador-fabric

Pipeline integrador de ingesta para Microsoft Fabric, guiado por metadata: lleva tablas y archivos de distintos orígenes a un lakehouse Bronze (histórico, tal cual llega) y de ahí a Silver (tipado, deduplicado y conciliado). Incluye una app para dar de alta tablas, lanzar cargas y monitorearlas.

- **Orígenes:** SQL Server, PostgreSQL, ADLS Gen2, Azure Blob, Amazon S3 (archivos JSON, CSV, Parquet) y SharePoint (CSV y Excel).
- **Calidad:** conciliación con tolerancia cero en cada capa, claves únicas, control de tipos y de columnas, log de cada corrida.
- **Operación:** carga incremental con marca de agua, perfiles de cómputo, mantenimiento diario y ejecución con identidades de servicio (sin depender de usuarios).

| Carpeta | Contenido |
|---|---|
| [`docs/`](./docs) | Diseño multiorigen ([multiorigen.md](./docs/multiorigen.md)), contratos ([contratos_integrador.md](./docs/contratos_integrador.md)), diseño de la app ([app_integrador_diseno.md](./docs/app_integrador_diseno.md)) y diagrama del flujo ([flujo_integrador.html](./docs/flujo_integrador.html)) |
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

## Datos de cada instalación

Lo propio de cada empresa no se versiona: `integrador/ambientes/<nombre>.json`, el `.env` de Rayfin de la app (administradores, log, URL y marca) y, si hace falta, una carpeta local `instalaciones/` para su documentación y su logo.
