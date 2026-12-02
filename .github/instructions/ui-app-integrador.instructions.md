---
description: "Use when editing the UI of the integrator app (React/Tailwind pages and components in app_integrador/src): layout rules to avoid stacked/wrapped elements, tables, buttons, dates and texts."
applyTo: "app_integrador/src/**/*.tsx"
---
# Reglas de UI de la app del integrador

Preferencia explícita del usuario: **nada apilado ni partido en dos líneas** (botones, badges, filtros, fechas). Verificar cada cambio contra estas reglas antes de darlo por terminado.

## Una sola línea
- Grupos de botones, badges y chips: `flex flex-nowrap` (nunca `flex-wrap`) y cada botón con `whitespace-nowrap` (el `Boton` de `ui.tsx` ya lo trae). Única excepción: listas de valores (por ejemplo los chips de horarios) pueden pasar de línea; acciones y filtros no.
- Si no entran: acortar textos (`Cargar DEV`, `Pausar`), usar la variante compacta (`[&_button]:px-2.5 [&_button]:py-1 [&_button]:text-xs`), mover acciones secundarias a otro lugar (por ejemplo al detalle) o a un menú `⋯`. No resolverlo apilando.
- Estado + fecha en la misma línea (`flex items-center gap-2 whitespace-nowrap`), con fecha corta `fmtFechaCorta` y la completa en `title`.

## Ancho y desbordes
- Sin scroll horizontal en las tablas a ancho normal de escritorio: compactar columnas antes que ensanchar.
- En filas `flex` con título + acciones: el título con `min-w-0 flex-1` (y `truncate` + `title` si es largo); el bloque de acciones con `shrink-0`.
- Textos largos sin espacios (rutas de SharePoint, destinos, ids): `break-all` dentro de su columna o `truncate` + `title`; nunca que se salgan de la tarjeta (`Card` ya tiene `min-w-0`).
- Mensajes largos (errores, avisos): `TextoExpandible`.
- Campos con ancho fijo (`w-64`, `w-20`, `flex-1`) usan `claseInputSinAncho`, no `claseInput`: el `w-full` de `claseInput` le gana al `w-*` y el campo ocupa toda la fila, aplastando a los vecinos.
- Grillas de definición: `grid-cols-[8rem_minmax(0,1fr)]`.

## Convenciones
- Textos en español (Argentina); fechas y horas en 24 h (`fmtFecha`, `fmtFechaCorta`).
- Mostrar las tablas por su destino corto `origen.tabla`; la ruta del origen va en `title`.
- Tipos de origen con `NOMBRE_TIPO_ORIGEN`, no con el código.
- Botón `primario` neutro oscuro (`ink`); el color de marca (`brand-*`, `accent-*`) solo para identidad (franja, pestaña activa, login), y el rojo (`red-*`) para errores y acciones destructivas (`peligro`). La marca es configurable por instalación: no usar colores fijos de una empresa ni suponer que `brand` es rojo.
- Confirmaciones con el modal propio (no `window.confirm`); resultados de acciones con toasts.
- Botones que recargan datos: `BotonActualizar` (spinner, "Actualizado" y "Falló"); la función de carga devuelve `false` si algo falló.
- Repartir el espacio según el contenido: si una tarjeta queda angosta y su vecina vacía, ajustar las columnas de la grilla (por ejemplo `lg:col-span-2` para la de más datos).
