# app_integrador

Fabric App (Rayfin SDK 2.0.0) del pipeline integrador:

- **Desarrolladores:** alta y edición de sus tablas, «Cargar DEV», pausa en DEV, historial de corridas y uso de Spark.
- **Administradores:** además, conexiones, registro de orígenes, habilitación y horarios de PROD, baja de tablas y monitoreo.

Diseño, pantallas, permisos, funciones y pendientes: [docs/app_integrador_diseno.md](../docs/app_integrador_diseno.md). Reglas de UI: [.github/instructions/ui-app-integrador.instructions.md](../.github/instructions/ui-app-integrador.instructions.md).

## Estructura

| Ruta | Contenido |
|---|---|
| `rayfin/data/` | Entidades (`Conexion`, `SistemaOrigen`, `TablaIngesta`, `OrigenBaseDatos`, `OrigenArchivo`, `HabilitacionProd`, `Horario`, `Ambiente`), dominios (`dominios.ts`) y lista de administradores (`admins.ts`, generada por instalación) |
| `rayfin/connectors/logdev/`, `logprod/` | Conectores de solo lectura a `lh_int_control` de cada ambiente: log, métricas de Spark y perfil sugerido. El workspace y el SQL endpoint vienen de `INT_LOG_DEV_*` e `INT_LOG_PROD_*` (con un solo workspace, los mismos valores); la app filtra el log por la columna `ambiente` |
| `rayfin/functions/src/` | Funciones `lanzarCarga`, `estadoCarga`, `darDeBajaTabla`, `sincronizarProgramacion`, `obtenerProgramacion`, `ejecutarIdentidad`, `estadoIdentidad` y `listarPerfiles`. Buscan los items del integrador por nombre en el workspace de cada `Ambiente` |
| `scripts/configurar-instalacion.mjs` | Aplica la configuración de la instalación: administradores (`INT_ADMIN_EMAILS`) y marca (`INT_MARCA_*`) |
| `instalacion.env.ejemplo` | Variables de una instalación (administradores, log, URL de la app y marca) |
| `src/lib/reglas.ts` | Validación y nomenclatura; replican `nb_int_utils` |
| `src/services/` | Acceso a datos y funciones (`integrador.ts`) y lectura del log (`monitoreo.ts`) |
| `src/pages/` | Tablas, alta/edición, detalle, monitoreo, conexiones, orígenes y ambientes |
| `src/components/` | Acciones de tabla, confirmación, toasts, cargas en curso, selector de perfil, `BotonActualizar` |

## Instalación

Cada instalación (cada empresa) tiene su propio archivo `.env` de Rayfin, que no se versiona:

1. Copiar `instalacion.env.ejemplo` como `rayfin/.env` (o `rayfin/.env.<instalacion>`) y completarlo.
2. `npm run desplegar` (o `node scripts/configurar-instalacion.mjs --env-file rayfin/.env.<instalacion> && npx rayfin up --env-file rayfin/.env.<instalacion> --workspace-id <ws>`).
3. La primera vez, cargar `INT_APP_URL` con la URL que informa `rayfin up` y volver a desplegar (hace falta para el login).
4. En la app, pantalla **Ambientes**: cargar el workspace de DEV y de PROD y su service principal.

## Marca de cada empresa

La app no trae marca propia: sin configuración se ve neutra (nombre «Integrador», azul). Cada instalación define la suya en el mismo `.env`, y se aplica al desplegar:

| Variable | Qué cambia | Por defecto |
|---|---|---|
| `INT_MARCA_NOMBRE` | Título de la pestaña, encabezado (si no hay logo) y pie | `Integrador` |
| `INT_MARCA_LOGO` | Logo del encabezado y del login (png, svg, jpg o webp; ruta relativa a `app_integrador/`) | Sin logo: se muestra el nombre |
| `INT_MARCA_ICONO` | Ícono de la pestaña del navegador | `public/favicon.svg` |
| `INT_MARCA_COLOR_PRIMARIO` | Botones de marca, pestaña activa, franja superior (las escalas más claras y oscuras se derivan solas) | `#1f4e79` |
| `INT_MARCA_COLOR_ACENTO` | Detalle de la franja y distintivo de administrador | `#2e86de` |
| `INT_MARCA_COLOR_TEXTO` | Texto principal y botón primario | `#1f2937` |
| `INT_MARCA_FUENTE` | Fuente de Google Fonts (por ejemplo `Quicksand`) | La del sistema |

El logo y el ícono conviene guardarlos fuera del repo (por ejemplo en `instalaciones/<empresa>/marca/`, que no se versiona). `scripts/configurar-instalacion.mjs` valida los valores, copia las imágenes a `public/marca/` y genera `src/marca.generated.ts`; `vite.config.ts` aplica el título, el ícono, la fuente y los colores al HTML. Los errores y las acciones destructivas siguen en rojo, sin importar la marca.

## Comandos

```bash
npx rayfin login --tenant <tenant-id>
npm run dev            # frontend local contra el backend en Fabric
npm test && npx tsc -b && npm run lint
npx rayfin up --dry-run
npm run desplegar      # genera los administradores y corre rayfin up
npx rayfin up status
```

Un cambio de entidad que borre columnas o tablas requiere `npx rayfin up --force` y **pierde datos**: respaldar y revisar antes.

Para cambiar los administradores, editar `INT_ADMIN_EMAILS` en el `.env` de la instalación y volver a desplegar.
