# Seguridad — análisis de vulnerabilidades del repositorio

Seguimiento del reporte de seguridad del 10/12/2026 (Run ID `20261210T182408Z_integrador-fabric-v2-main`, modo whitebox: Betterleaks, Semgrep, OSV-Scanner, Grype y Checkov). El reporte encontró 40 hallazgos (3 críticos, 28 altos, 8 medios y 1 bajo).

## 1. Resultado

| | Hallazgos | Críticos |
|---|---|---|
| Reporte original | 40 | 3 |
| Después de las correcciones (v0.3.9) | 28 | 0 |

Los 28 que quedan son dependencias de `@microsoft/rayfin-cli` y se aceptan como riesgo (sección 3). Se verificó con OSV-Scanner 2.7.1, la misma base que usa el reporte.

## 2. Corregidos (v0.3.9)

| Hallazgo | Corrección |
|---|---|
| Contraseña en `app_integrador/src/services/MockAuthService.ts` (Betterleaks) | Era la cuenta ficticia del backend local de desarrollo (no existe en ningún servicio, no había nada que revocar). Ahora sale de `VITE_LOCAL_DEV_PASSWORD` (`.env.local`, no versionado) o se genera por navegador. No se reescribió el historial: no hay credencial real y rompería los clones y los tags de las releases |
| `subprocess` con `shell=True` en `integrador/fab.py` (Semgrep) | `az` se invoca con lista de argumentos, sin shell (las dos llamadas del archivo) |
| cross-spawn 7.0.6 (1 crítico, 2 altos) | 7.1.2, dentro del rango que pide eslint |
| minimatch 11.0.9 (1 bajo; también en `rayfin/functions`) | 11.0.12, dentro del rango |
| tar 7.5.23 (1 de 23) | 7.5.24, dentro del rango que pide rayfin-cli |
| vitest 3.2.7, @vitest/mocker 3.2.7, tinypool 1.1.1 (2 críticos, 3 medios) | vitest 4.1.12 (solo tests; tinypool deja de usarse) |

**Cómo se validó:** cada cambio en una rama aparte; 83/83 tests, typecheck y lint; el build de la app quedó idéntico byte a byte (las dependencias corregidas no llegan a la app publicada); actualización real de una instalación DEV+PROD con el instalador desde la rama y revisión de la app desplegada.

## 3. Riesgo aceptado: dependencias de rayfin-cli (28)

| Librería | Hallazgos | Versión | Corrige en | La exige |
|---|---|---|---|---|
| tar | 22 | 7.5.24 | 8.0.x | `@microsoft/rayfin-tools-common` (`~7.5.15`) |
| glob | 2 | 13.0.7 | 14.0.6 | `@microsoft/rayfin-cli` (`^13.0.6`) |
| minimatch | 2 | 10.2.6 | 11.0.8 | glob 13 y archiver (de rayfin-cli) |
| @azure/msal-node | 1 | 5.6.0 | 7.1.0 | `@microsoft/rayfin-cli` (`^5.5.0`) |
| zod | 1 | 4.3.6 | 4.6.6 | `@microsoft/rayfin-tools-common` (`~4.3.6`) |

**Por qué se aceptan:**

- **No llegan a la app publicada.** `rayfin-cli` es la herramienta de despliegue (`rayfin up`): corre en la máquina de quien instala, no en Fabric ni en el navegador de los usuarios. Se verificó que ninguna de estas librerías está en el build de la app.
- **Las entradas son de confianza.** tar, glob y minimatch procesan los archivos del propio repositorio y los paquetes que baja npm; los ataques descriptos requieren un archivo o un patrón armado por un atacante.
- **msal-node** (el más relevante, por ser autenticación): el hallazgo afecta el flujo *authorization code* contra un endpoint controlado por un atacante. La CLI autentica contra Entra ID de Microsoft.
- **No se pueden corregir sin forzar versiones.** La última versión de rayfin-cli (2.1.0) exige los mismos rangos. Forzarlas con `overrides` (versiones mayores de tar, glob y msal-node) puede romper el despliegue de la app, que es lo que se quiere proteger.

**Seguimiento:** revisar en cada versión nueva de `@microsoft/rayfin-cli` si actualiza estas dependencias; actualizarla y volver a escanear. Si se exigiera corregirlas antes, probar `overrides` en una rama aparte con una instalación completa antes de publicar.

## 4. Lo que el reporte no cubrió

- **DAST** (ZAP, Nuclei): no se ejecutó (sin URL). La app desplegada y sus funciones, donde están los controles de permisos, no se probaron dinámicamente.
- **Dependency-Check:** no se ejecutó (sin API key de NVD).
- **Instalador** (`package.json` de la raíz): sin vulnerabilidades según `npm audit` y OSV-Scanner.

## 5. Cómo repetir el análisis

```bash
# Desde la raíz del repo, con OSV-Scanner (https://github.com/google/osv-scanner/releases)
osv-scanner scan source -r .
# Dependencias de cada paquete
npm audit            # raíz (instalador)
cd app_integrador && npm audit
```
