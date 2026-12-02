/**
 * Aplica la configuración de una instalación, leída del archivo .env de Rayfin
 * (por defecto rayfin/.env; otro con --env-file <ruta> o RAYFIN_ENV_FILE, igual que `rayfin up`).
 * Las variables de la terminal tienen prioridad sobre las del archivo.
 *
 * 1. Administradores (obligatorio). Las reglas de permiso de Rayfin solo comparan claims contra valores fijos, así
 *    que la lista se compila en rayfin/data/admins.config.ts y rayfin/functions/src/admins.config.ts.
 *      INT_ADMIN_EMAILS=persona1@empresa.com,persona2@empresa.com
 *
 * 2. Marca (opcional; sin estas variables la app queda neutra). Escribe src/marca.generated.ts y
 *    src/marca.generated.json, y copia el logo y el ícono a public/marca/.
 *      INT_MARCA_NOMBRE=Mi Empresa              nombre en el título, el encabezado y el pie
 *      INT_MARCA_LOGO=ruta/al/logo.png          ruta relativa a app_integrador/ (png, svg, jpg o webp)
 *      INT_MARCA_ICONO=ruta/al/icono.png        ícono de la pestaña del navegador
 *      INT_MARCA_COLOR_PRIMARIO=#1f4e79         botones de marca, pestaña activa, franja superior
 *      INT_MARCA_COLOR_ACENTO=#2e86de           detalle de la franja, distintivo de administrador
 *      INT_MARCA_COLOR_TEXTO=#1f2937            texto principal y botón primario
 *      INT_MARCA_FUENTE=Quicksand               fuente de Google Fonts (vacío: la del sistema)
 *
 * Ninguno de los archivos generados se versiona. Con --permitir-ejemplo, si faltan los administradores usa uno de
 * ejemplo (solo para tests y typecheck).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const i = args.indexOf('--env-file');
const archivoEnv = resolve(raiz, i >= 0 ? args[i + 1] : (process.env.RAYFIN_ENV_FILE ?? 'rayfin/.env'));
const permitirEjemplo = args.includes('--permitir-ejemplo');

function leerEnv(ruta) {
  if (!existsSync(ruta)) return {};
  return Object.fromEntries(
    readFileSync(ruta, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
  );
}

const archivo = leerEnv(archivoEnv);
const variable = (nombre) => (process.env[nombre] || archivo[nombre] || '').trim();
const errores = [];

// ---------------------------------------------------------------- Administradores

let emails = [...new Set(variable('INT_ADMIN_EMAILS').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean))];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const invalidos = emails.filter((e) => !EMAIL.test(e));
if (invalidos.length) errores.push(`INT_ADMIN_EMAILS tiene emails inválidos: ${invalidos.join(', ')}`);
if (!emails.length) {
  if (permitirEjemplo) {
    emails = ['admin@ejemplo.com'];
    console.warn('INT_ADMIN_EMAILS no está definido: se usa un administrador de ejemplo (solo para tests).');
  } else {
    errores.push(`Falta INT_ADMIN_EMAILS en ${archivoEnv} (ver instalacion.env.ejemplo).`);
  }
}

// ---------------------------------------------------------------- Marca

const COLOR = /^#[0-9a-fA-F]{6}$/;
const FUENTE = /^[A-Za-z0-9 ]{1,60}$/;
const IMAGEN = new Set(['.png', '.svg', '.jpg', '.jpeg', '.webp', '.ico']);

function color(nombre, porDefecto) {
  const v = variable(nombre);
  if (!v) return porDefecto;
  if (!COLOR.test(v)) errores.push(`${nombre} debe ser un color #rrggbb (recibido: ${v}).`);
  return v.toLowerCase();
}

function imagen(nombre) {
  const v = variable(nombre);
  if (!v) return null;
  const origen = resolve(raiz, v);
  const ext = extname(origen).toLowerCase();
  if (!existsSync(origen)) errores.push(`${nombre}: no existe el archivo ${origen}.`);
  else if (!IMAGEN.has(ext)) errores.push(`${nombre}: formato no admitido (${ext}); usar png, svg, jpg, webp o ico.`);
  return { origen, ext };
}

const fuente = variable('INT_MARCA_FUENTE');
if (fuente && !FUENTE.test(fuente)) errores.push('INT_MARCA_FUENTE debe ser el nombre de una fuente de Google Fonts.');

const marca = {
  nombre: variable('INT_MARCA_NOMBRE') || 'Integrador',
  colorPrimario: color('INT_MARCA_COLOR_PRIMARIO', '#1f4e79'),
  colorAcento: color('INT_MARCA_COLOR_ACENTO', '#2e86de'),
  colorTexto: color('INT_MARCA_COLOR_TEXTO', '#1f2937'),
  fuente: fuente || null,
  logo: null,
  icono: null,
};
const logo = imagen('INT_MARCA_LOGO');
const icono = imagen('INT_MARCA_ICONO');

if (errores.length) {
  for (const e of errores) console.error(e);
  process.exit(1);
}

// ---------------------------------------------------------------- Escritura

const aviso = '// Generado por scripts/configurar-instalacion.mjs. No editar ni versionar.\n';
const admins = `${aviso}export const ADMIN_EMAILS_INSTALACION = ${JSON.stringify(emails, null, 2).replace(/"/g, "'")} as const;\n`;
writeFileSync(resolve(raiz, 'rayfin/data/admins.config.ts'), admins);
writeFileSync(resolve(raiz, 'rayfin/functions/src/admins.config.ts'), admins);

const carpetaMarca = resolve(raiz, 'public/marca');
rmSync(carpetaMarca, { recursive: true, force: true });
if (logo || icono) mkdirSync(carpetaMarca, { recursive: true });
if (logo) {
  copyFileSync(logo.origen, resolve(carpetaMarca, `logo${logo.ext}`));
  marca.logo = `/marca/logo${logo.ext}`;
}
if (icono) {
  copyFileSync(icono.origen, resolve(carpetaMarca, `icono${icono.ext}`));
  marca.icono = `/marca/icono${icono.ext}`;
}
writeFileSync(resolve(raiz, 'src/marca.generated.json'), `${JSON.stringify(marca, null, 2)}\n`);
writeFileSync(
  resolve(raiz, 'src/marca.generated.ts'),
  `${aviso}export interface Marca {\n  nombre: string;\n  colorPrimario: string;\n  colorAcento: string;\n  colorTexto: string;\n  fuente: string | null;\n  logo: string | null;\n  icono: string | null;\n}\n\n` +
    `export const MARCA: Marca = ${JSON.stringify(marca, null, 2)};\n`,
);

console.log(`Administradores (${emails.length}): ${emails.join(', ')}`);
console.log(`Marca: ${marca.nombre}${marca.logo ? ' (con logo)' : ''} · ${marca.colorPrimario} / ${marca.colorAcento}`);
