#!/usr/bin/env node
/**
 * Instalador del integrador con formulario: levanta un servidor local (solo 127.0.0.1, con un token aleatorio en la
 * URL) y abre el navegador. Login (si hace falta), formulario, plan, instalacion y resultado.
 *
 *   npm run instalar                                    (desde un clon del repo)
 *   npx github:PiConsulting/integrador-fabric-v2        (sin clonar nada)
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Fabric } from './fabric.mjs';
import {
  GUID, NOMBRE_INSTALACION, POR_DEFECTO, VERSION, aplicar, dirInstalacion, dirInstalaciones, guardarConfig,
  iniciarSesion, leerConfig, listarInstalaciones, planificar, repetirPrueba, validarConfig,
} from './nucleo.mjs';

const UI = join(dirname(fileURLToPath(import.meta.url)), 'ui');
const TOKEN = randomBytes(24).toString('hex');
const ESTATICOS = { '/': 'index.html', '/app.js': 'app.js', '/estilos.css': 'estilos.css', '/logo-pi.png': 'logo-pi.png', '/favicon.svg': 'favicon.svg' };
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const EXT_IMAGEN = { 'image/png': '.png', 'image/svg+xml': '.svg', 'image/jpeg': '.jpg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico' };
const TIPOS_IMAGEN = { '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon' };

let sesion = null;
let fabric = null;
/** Una sola ejecucion a la vez: plan y luego aplicar. Los eventos se guardan para reenviarlos si se recarga la pagina. */
const ejecucion = { fase: 'inactiva', eventos: [], nombre: null, plId: null, ctx: null };
const suscriptores = new Set();

function emitir(evento) {
  const e = { ...evento, en: Date.now() };
  ejecucion.eventos.push(e);
  for (const res of suscriptores) res.write(`data: ${JSON.stringify(e)}\n\n`);
}

function contexto(nombre, cfg) {
  return {
    nombre, cfg, sesion, fabric,
    log: (texto, tipo = 'log') => emitir({ tipo, texto }),
    aviso: (texto) => emitir({ tipo: 'aviso', texto }),
    etapa: (texto) => emitir({ tipo: 'etapa', texto }),
  };
}

async function correr(fase, fn) {
  ejecucion.fase = fase;
  try {
    await fn();
  } catch (e) {
    ejecucion.fase = 'error';
    emitir({ tipo: 'error', texto: e.message });
  }
}

/** Guarda logo e icono subidos desde el formulario en la carpeta de la instalacion; devuelve la ruta relativa. */
function guardarImagen(nombre, clave, archivo) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(archivo?.datos ?? '');
  const ext = m && EXT_IMAGEN[m[1]];
  if (!ext) throw new Error(`El ${clave} debe ser una imagen PNG, SVG, JPG o ICO.`);
  const dir = join(dirInstalacion(nombre), 'marca');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${clave}${ext}`), Buffer.from(m[2], 'base64'));
  return `marca/${clave}${ext}`;
}

// ---------------------------------------------------------------- API

const rutas = {
  'GET /api/estado': async () => ({
    version: VERSION,
    sesion: sesion && { usuario: sesion.usuario, tenant: sesion.tenant },
    instalaciones: listarInstalaciones(),
    carpetaInstalaciones: dirInstalaciones(),
    fase: ejecucion.fase,
    nombre: ejecucion.nombre,
  }),

  'POST /api/sesion': async (cuerpo) => {
    sesion = await iniciarSesion({ interactivo: !!cuerpo.otraCuenta });
    fabric = new Fabric(sesion.token);
    return { usuario: sesion.usuario, tenant: sesion.tenant };
  },

  'GET /api/instalacion': async (_, q) => {
    const nombre = q.get('nombre') ?? '';
    if (nombre && !NOMBRE_INSTALACION.test(nombre)) throw new Error('Nombre de instalacion invalido.');
    const cfg = nombre ? leerConfig(nombre) : null;
    if (cfg) return { nueva: false, cfg };
    const nueva = structuredClone(POR_DEFECTO);
    nueva.app.admins = sesion?.usuario?.includes('@') ? sesion.usuario.toLowerCase() : '';
    return { nueva: true, cfg: nueva };
  },

  'GET /api/workspaces': async () => {
    const capacidades = new Map((await fabric.lista('/capacities')).map((c) => [c.id, c]));
    return (await fabric.lista('/workspaces'))
      .filter((w) => w.capacityId && w.type === 'Workspace')
      .map((w) => {
        const c = capacidades.get(w.capacityId);
        return { id: w.id, nombre: w.displayName, capacidad: c ? `${c.displayName} (${c.sku})` : '' };
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  },

  'GET /api/opciones-workspace': async (_, q) => {
    const ws = q.get('id');
    if (!GUID.test(ws ?? '')) throw new Error('Workspace invalido.');
    const [items, carpetas] = await Promise.all([fabric.lista(`/workspaces/${ws}/items`), fabric.lista(`/workspaces/${ws}/folders`)]);
    const porId = new Map(carpetas.map((c) => [c.id, c]));
    const ruta = (c) => (c.parentFolderId && porId.has(c.parentFolderId) ? `${ruta(porId.get(c.parentFolderId))}/` : '') + c.displayName;
    return {
      lakehouses: items.filter((i) => i.type === 'Lakehouse').map((i) => i.displayName).sort(),
      carpetas: carpetas.map(ruta).sort(),
      apps: items.filter((i) => i.type === 'SQLDatabase' && i.displayName.startsWith('app_')).map((i) => i.displayName).sort(),
    };
  },

  'GET /api/conexiones': async () => (await fabric.lista('/connections'))
    .map((c) => ({
      nombre: c.displayName,
      tipo: c.connectionDetails?.type ?? '',
      credencial: c.credentialDetails?.credentialType ?? '',
    }))
    .filter((c) => c.nombre)
    .sort((a, b) => a.nombre.localeCompare(b.nombre)),

  'POST /api/plan': async (cuerpo) => {
    if (['plan', 'aplicando', 'probando'].includes(ejecucion.fase)) throw new Error('Ya hay una ejecucion en curso.');
    const { nombre, cfg, archivos = {} } = cuerpo;
    if (!NOMBRE_INSTALACION.test(nombre ?? '')) throw new Error('Nombre de instalacion invalido.');
    const errores = validarConfig(cfg);
    if (Object.keys(errores).length) return { errores };
    cfg.app ??= {};
    if (cfg.ambiente === 'DEV_PROD') cfg.app.instalar = 's';
    cfg.app.marca ??= {};
    for (const clave of ['logo', 'icono']) {
      if (archivos[clave]) cfg.app.marca[clave] = guardarImagen(nombre, clave, archivos[clave]);
    }
    const previa = leerConfig(nombre);
    if (previa?.app_base_datos_id && previa.workspace_id === cfg.workspace_id) cfg.app_base_datos_id = previa.app_base_datos_id;
    else delete cfg.app_base_datos_id;
    guardarConfig(nombre, cfg);
    Object.assign(ejecucion, { eventos: [], nombre, plId: null, ctx: contexto(nombre, cfg), inicio: Date.now() });
    void correr('plan', async () => {
      const { plId, plan } = await planificar(ejecucion.ctx);
      ejecucion.plId = plId;
      ejecucion.fase = plan.estado === 'CONFLICTOS' ? 'conflictos' : 'plan_listo';
      emitir({ tipo: 'plan', plan, primeraVez: !cfg.app_base_datos_id });
    });
    return { iniciado: true };
  },

  'POST /api/aplicar': async (cuerpo) => {
    if (ejecucion.fase !== 'plan_listo') throw new Error('Primero hay que correr una revisión sin conflictos.');
    void correr('aplicando', async () => {
      const resumen = await aplicar(ejecucion.ctx, ejecucion.plId, { prueba: cuerpo.prueba ? true : undefined });
      ejecucion.fase = 'listo';
      ejecucion.resumen = resumen;
      emitir({ tipo: 'fin', resumen, duracionMs: Date.now() - ejecucion.inicio });
    });
    return { iniciado: true };
  },

  'POST /api/prueba': async (cuerpo) => {
    if (['plan', 'aplicando', 'probando'].includes(ejecucion.fase)) throw new Error('Ya hay una ejecución en curso.');
    const nombre = cuerpo.nombre ?? ejecucion.nombre;
    const cfg = NOMBRE_INSTALACION.test(nombre ?? '') ? leerConfig(nombre) : null;
    if (!cfg) throw new Error('No existe esa instalación.');
    if (!cfg.app_base_datos_id && !cfg.app_externa?.workspace_id) {
      throw new Error('La instalación todavía no está enlazada con una app: primero hay que instalarla.');
    }
    // Conserva el resumen de la instalacion si la prueba se repite al terminarla.
    const resumen = ['listo', 'probado'].includes(ejecucion.fase) && ejecucion.nombre === nombre ? ejecucion.resumen : null;
    Object.assign(ejecucion, { eventos: [], nombre, ctx: contexto(nombre, cfg), inicio: Date.now(), resumen });
    void correr('probando', async () => {
      const pruebas = await repetirPrueba(ejecucion.ctx);
      ejecucion.fase = 'probado';
      emitir({ tipo: 'prueba', pruebas, resumen });
    });
    return { iniciado: true };
  },

  'POST /api/salir': async () => {
    setTimeout(() => process.exit(0), 200);
    return { ok: true };
  },
};

// ---------------------------------------------------------------- Servidor

function responder(res, codigo, cuerpo) {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(cuerpo));
}

function leerCuerpo(req) {
  return new Promise((ok, mal) => {
    let datos = '';
    req.on('data', (c) => {
      datos += c;
      if (datos.length > 10_000_000) mal(new Error('Cuerpo demasiado grande.'));
    });
    req.on('end', () => {
      try {
        ok(datos ? JSON.parse(datos) : {});
      } catch {
        mal(new Error('JSON invalido.'));
      }
    });
  });
}

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  // Solo se atiende el propio host (evita DNS rebinding) y la API exige el token de esta sesion.
  if (req.headers.host !== `127.0.0.1:${servidor.address().port}`) return responder(res, 403, { error: 'Host no permitido.' });
  if (req.method === 'GET' && ESTATICOS[url.pathname]) {
    const archivo = ESTATICOS[url.pathname];
    res.writeHead(200, { 'Content-Type': TIPOS[extname(archivo)], 'Cache-Control': 'no-store' });
    return res.end(readFileSync(join(UI, archivo)));
  }
  if (!url.pathname.startsWith('/api/')) return responder(res, 404, { error: 'No existe.' });
  const token = req.headers['x-token'] ?? url.searchParams.get('t');
  if (token !== TOKEN) return responder(res, 401, { error: 'Token invalido.' });

  // Logo o icono ya guardado de una instalacion, para la vista previa de la marca.
  if (url.pathname === '/api/marca') {
    const nombre = url.searchParams.get('nombre') ?? '';
    const clave = url.searchParams.get('archivo');
    const ruta = NOMBRE_INSTALACION.test(nombre) && ['logo', 'icono'].includes(clave) ? leerConfig(nombre)?.app?.marca?.[clave] : null;
    const base = dirInstalacion(nombre);
    const archivo = ruta ? resolve(base, ruta) : null;
    const tipo = archivo && TIPOS_IMAGEN[extname(archivo).toLowerCase()];
    if (!archivo || !tipo || !archivo.startsWith(base) || !existsSync(archivo)) return responder(res, 404, { error: 'No existe.' });
    res.writeHead(200, { 'Content-Type': tipo, 'Cache-Control': 'no-store' });
    return res.end(readFileSync(archivo));
  }
  if (url.pathname === '/api/eventos') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    for (const e of ejecucion.eventos) res.write(`data: ${JSON.stringify(e)}\n\n`);
    suscriptores.add(res);
    req.on('close', () => suscriptores.delete(res));
    return undefined;
  }
  const ruta = rutas[`${req.method} ${url.pathname}`];
  if (!ruta) return responder(res, 404, { error: 'No existe.' });
  if (url.pathname !== '/api/estado' && url.pathname !== '/api/sesion' && url.pathname !== '/api/salir' && !sesion) {
    return responder(res, 401, { error: 'Primero hay que iniciar sesion.' });
  }
  try {
    const cuerpo = req.method === 'POST' ? await leerCuerpo(req) : {};
    responder(res, 200, await ruta(cuerpo, url.searchParams));
  } catch (e) {
    responder(res, 500, { error: e.message });
  }
  return undefined;
});

function abrirNavegador(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', `"${url}"`]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: true }).unref();
}

servidor.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${servidor.address().port}/#t=${TOKEN}`;
  console.log(`Instalador del integrador v${VERSION}`);
  console.log(`Se abre el navegador con el formulario. Si no se abre, entrar a:\n  ${url}`);
  console.log('Dejar esta ventana abierta hasta terminar (Ctrl+C para cerrar).');
  if (!process.argv.includes('--sin-navegador')) abrirNavegador(url);
});
