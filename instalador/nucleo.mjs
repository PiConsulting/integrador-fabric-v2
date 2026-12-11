/**
 * Logica del instalador, compartida por el formulario (ui.mjs) y la consola (instalar.mjs).
 * Todo lo que informa pasa por ctx.log (texto) y ctx.etapa (titulo de etapa), para mostrarlo en cualquiera de los dos.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AzureCliCredential, InteractiveBrowserCredential } from '@azure/identity';

import { Fabric, definicionNotebook, definicionNotebookPython, definicionPipeline } from './fabric.mjs';

export const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP_FUENTE = join(RAIZ, 'app_integrador');
export const VERSION = readFileSync(join(RAIZ, 'VERSION'), 'utf8').trim();
const REPO = 'https://github.com/PiConsulting/integrador-fabric-v2';
const SUB = { despliegue: '00_despliegue', app: '06_app' };
export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NOMBRE_INSTALACION = /^[a-z0-9][a-z0-9_-]*$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const KV_URL = /^https:\/\/[a-z0-9-]+\.vault\.azure\.net\/?$/i;
const SECRETO = /^[0-9a-zA-Z-]{1,127}$/;
const COLOR = /^#[0-9a-f]{6}$/i;

/** Valores por defecto de una instalacion nueva. */
export const POR_DEFECTO = {
  carpeta: 'Integrador', ambiente: 'PROD', lh_bronze: 'lh_bronze', lh_silver: 'lh_silver', lh_control: 'lh_int_control',
  schema_staging: 'stg', conexion_pipelines: '', conexion_notebook: '', sp_kv_url: '', sp_secreto_client_id: '',
  sp_secreto_client_secret: '', sp_secreto_tenant: '', hora_mantenimiento: '00:00',
  zona_horaria: 'America/Argentina/Buenos_Aires', zona_horaria_fabric: 'Argentina Standard Time',
  app: { instalar: 's', nombre_item: 'app_int_integrador', admins: '', workspace_otro_ambiente: '', marca: {} },
  app_externa: { workspace_id: '', nombre_item: 'app_int_integrador' },
};

// ---------------------------------------------------------------- Configuraciones guardadas

/**
 * Donde se guardan las instalaciones: dentro del repo si se corre desde un clon (instalaciones/, no se versiona);
 * si se corre con npx desde GitHub, en la carpeta del usuario. INT_INSTALACIONES lo fuerza.
 */
export function dirInstalaciones() {
  if (process.env.INT_INSTALACIONES) return resolve(process.env.INT_INSTALACIONES);
  return existsSync(join(RAIZ, '.git')) ? join(RAIZ, 'instalaciones') : join(homedir(), '.integrador-fabric', 'instalaciones');
}

export const dirInstalacion = (nombre) => join(dirInstalaciones(), nombre);
const archivoConfig = (nombre) => join(dirInstalacion(nombre), 'instalacion.json');

export function listarInstalaciones() {
  const dir = dirInstalaciones();
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(archivoConfig(d.name)))
    .map((d) => d.name)
    .sort();
}

export function leerConfig(nombre) {
  const ruta = archivoConfig(nombre);
  return existsSync(ruta) ? JSON.parse(readFileSync(ruta, 'utf8')) : null;
}

export function guardarConfig(nombre, cfg) {
  mkdirSync(dirInstalacion(nombre), { recursive: true });
  writeFileSync(archivoConfig(nombre), `${JSON.stringify(cfg, null, 2)}\n`);
}

/** Errores de una configuracion, por campo (claves con punto para los anidados). Vacio = valida. */
export function validarConfig(cfg) {
  const e = {};
  const req = (k, v, msg) => { if (!v) e[k] = msg; };
  if (!GUID.test(cfg.workspace_id ?? '')) e.workspace_id = 'Elegí el workspace donde se instala.';
  if (!['DEV', 'PROD', 'DEV_PROD'].includes(cfg.ambiente)) e.ambiente = 'DEV, PROD o los dos.';
  if (cfg.ambiente === 'DEV_PROD') {
    if (!GUID.test(cfg.workspace_id_dev ?? '')) e.workspace_id_dev = 'Elegí el workspace de desarrollo.';
    else if (cfg.workspace_id_dev === cfg.workspace_id) e.workspace_id_dev = 'Tiene que ser otro workspace que el de producción.';
  }
  for (const k of ['lh_bronze', 'lh_silver', 'lh_control']) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,255}$/.test(cfg[k] ?? '')) e[k] = 'Letras, números y _; empieza con letra.';
  }
  if (!/^[a-z][a-z0-9_]*$/.test(cfg.schema_staging ?? '')) e.schema_staging = 'Minúsculas, números y _.';
  req('conexion_pipelines', cfg.conexion_pipelines, 'Elegí la conexión FabricDataPipelines.');
  req('conexion_notebook', cfg.conexion_notebook, 'Elegí la conexión Notebook.');
  if (cfg.sp_kv_url || cfg.sp_secreto_client_id || cfg.sp_secreto_client_secret) {
    if (!KV_URL.test(cfg.sp_kv_url ?? '')) e.sp_kv_url = 'URL del Key Vault, por ejemplo https://mi-kv.vault.azure.net/.';
    if (!SECRETO.test(cfg.sp_secreto_client_id ?? '')) e.sp_secreto_client_id = 'Nombre del secreto (letras, números y guiones).';
    if (!SECRETO.test(cfg.sp_secreto_client_secret ?? '')) e.sp_secreto_client_secret = 'Nombre del secreto (letras, números y guiones).';
  }
  if (cfg.sp_secreto_tenant && !SECRETO.test(cfg.sp_secreto_tenant)) e.sp_secreto_tenant = 'Nombre del secreto (letras, números y guiones).';
  if (cfg.hora_mantenimiento && !HORA.test(cfg.hora_mantenimiento)) e.hora_mantenimiento = 'Formato HH:mm.';
  if (cfg.app?.instalar === 's' || cfg.ambiente === 'DEV_PROD') {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,100}$/.test(cfg.app.nombre_item ?? '')) e['app.nombre_item'] = 'Letras, números y _.';
    const admins = (cfg.app.admins ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!admins.length || admins.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) {
      e['app.admins'] = 'Uno o más emails separados por coma.';
    }
    if (cfg.app.workspace_otro_ambiente && !GUID.test(cfg.app.workspace_otro_ambiente)) e['app.workspace_otro_ambiente'] = 'Workspace inválido.';
    for (const k of ['color_primario', 'color_acento', 'color_texto']) {
      const v = cfg.app.marca?.[k];
      if (v && !COLOR.test(v)) e[`app.marca.${k}`] = 'Color #rrggbb.';
    }
  } else if (cfg.app_externa?.workspace_id && !GUID.test(cfg.app_externa.workspace_id)) {
    e['app_externa.workspace_id'] = 'Workspace inválido.';
  }
  return e;
}

// ---------------------------------------------------------------- Sesion

/**
 * Inicia sesion: primero con Azure CLI (az login) si hay sesion; si no, o si se pide otra cuenta, con el navegador.
 * Devuelve { token, claims } (token es una funcion que renueva el token de la API de Fabric).
 */
export async function iniciarSesion({ interactivo = false, tenant } = {}) {
  const alcance = 'https://api.fabric.microsoft.com/.default';
  const opciones = tenant ? { tenantId: tenant } : {};
  let credencial = interactivo ? null : new AzureCliCredential(opciones);
  let t;
  if (credencial) {
    try {
      t = (await credencial.getToken(alcance)).token;
    } catch {
      credencial = null;
    }
  }
  if (!credencial) {
    credencial = new InteractiveBrowserCredential({ tenantId: tenant || 'organizations' });
    t = (await credencial.getToken(alcance)).token;
  }
  const claims = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
  return {
    token: async () => (await credencial.getToken(alcance)).token,
    /** Token para otro recurso (por ejemplo la base de la app: https://database.windows.net/.default). */
    tokenPara: async (scope) => (await credencial.getToken(scope)).token,
    claims,
    usuario: claims.upn ?? claims.unique_name ?? claims.email ?? claims.oid,
    tenant: claims.tid,
  };
}

// ---------------------------------------------------------------- Integrador (nb_int_deploy)

const PARAMETROS_DEPLOY = ['modo', 'paquete', 'ambiente', 'carpeta', 'lh_bronze', 'lh_silver', 'lh_control',
  'schema_staging', 'zona_horaria', 'zona_horaria_fabric', 'conexion_pipelines', 'conexion_notebook', 'sp_kv_url',
  'sp_secreto_client_id', 'sp_secreto_client_secret', 'sp_secreto_tenant', 'app_workspace_id', 'app_base_datos_id',
  'hora_mantenimiento', 'prueba', 'permitir_staging_con_tablas'];

/** Zip del release de esta version; si no existe, la rama main. */
export async function paquete(log = () => {}) {
  const tag = `${REPO}/archive/refs/tags/v${VERSION}.zip`;
  const r = await fetch(tag, { method: 'HEAD', redirect: 'follow' });
  if (r.ok) return tag;
  log(`No existe el release v${VERSION}: se usa la rama main del repo.`);
  return `${REPO}/archive/refs/heads/main.zip`;
}

/** Sube nb_int_deploy y el pipeline que la envuelve (para leer su resultado). Devuelve el id del pipeline. */
async function prepararDespliegue(fabric, cfg) {
  const ws = cfg.workspace_id;
  const carpeta = await fabric.carpeta(ws, [cfg.carpeta, SUB.despliegue].filter(Boolean).join('/'));
  const nb = await fabric.crearOActualizar(ws, 'nb_int_deploy', 'Notebook', carpeta,
    definicionNotebook(join(RAIZ, 'integrador', 'despliegue', 'nb_int_deploy.py')));
  const pl = {
    properties: {
      description: 'Ejecuta nb_int_deploy (lo usa el instalador para leer el plan y el resultado).',
      activities: [{
        name: 'Desplegar', type: 'TridentNotebook', dependsOn: [], policy: { timeout: '0.03:00:00', retry: 0 },
        typeProperties: {
          notebookId: nb, workspaceId: ws,
          parameters: Object.fromEntries(PARAMETROS_DEPLOY.map((p) => [p, {
            value: { value: `@pipeline().parameters.${p}`, type: 'Expression' }, type: 'string' }])),
        },
      }],
      parameters: Object.fromEntries(PARAMETROS_DEPLOY.map((p) => [p, { type: 'string', defaultValue: '' }])),
    },
  };
  return fabric.crearOActualizar(ws, 'pl_int_deploy', 'DataPipeline', carpeta, definicionPipeline(pl));
}

async function correrDeploy(fabric, cfg, plId, modo, extra = {}) {
  const parametros = {
    ...Object.fromEntries(PARAMETROS_DEPLOY.map((p) => [p, String(cfg[p] ?? '')])),
    modo, paquete: cfg.paquete, prueba: '0', permitir_staging_con_tablas: cfg.permitir_staging_con_tablas ?? '0', ...extra,
  };
  const job = await fabric.correrJob(cfg.workspace_id, plId, 'Pipeline', parametros);
  const actividades = (await fabric.call('POST',
    `/workspaces/${cfg.workspace_id}/datapipelines/pipelineruns/${job.id}/queryactivityruns`,
    { filters: [], lastUpdatedAfter: '2020-01-01T00:00:00Z', lastUpdatedBefore: '2100-01-01T00:00:00Z' })).value ?? [];
  const salida = actividades.map((a) => a.output?.result?.exitValue).find(Boolean);
  if (salida) return JSON.parse(salida);
  const error = actividades.map((a) => a.error?.message).find(Boolean) ?? job.failureReason?.message ?? job.status;
  throw new Error(`nb_int_deploy fallo: ${String(error).slice(0, 2000)}`);
}

// ---------------------------------------------------------------- App (Rayfin)

const EXCLUIR = ['node_modules', 'dist', '.temp', '.env.local', 'tsconfig.tsbuildinfo', '.deployments.json',
  'marca.generated.ts', 'marca.generated.json', 'admins.config.ts'];
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** Corre un comando y pasa su salida, linea por linea, a log. Si falla, el error lleva las ultimas lineas (la causa). */
function ejecutar(comando, cwd, log, env = {}) {
  return new Promise((ok, mal) => {
    const p = spawn(comando, { cwd, shell: true, env: { ...process.env, ...env, FORCE_COLOR: '0', NO_COLOR: '1' } });
    let resto = '';
    const ultimas = [];
    const registrar = (l) => {
      const limpia = l.replace(ANSI, '');
      if (!limpia.trim()) return;
      log(limpia, 'detalle');
      ultimas.push(limpia.trim());
      if (ultimas.length > 40) ultimas.shift();
    };
    const linea = (buf) => {
      const partes = (resto + buf.toString()).split(/\r?\n/);
      resto = partes.pop();
      for (const l of partes) registrar(l);
    };
    p.stdout.on('data', linea);
    p.stderr.on('data', linea);
    p.on('error', mal);
    p.on('close', (codigo) => {
      registrar(resto);
      if (codigo === 0) return ok();
      // Rayfin explica el motivo a partir de "Deployment failed"; si no, las ultimas lineas.
      const desde = ultimas.findIndex((l) => /deployment failed|error/i.test(l));
      const causa = (desde >= 0 ? ultimas.slice(desde) : ultimas.slice(-8)).slice(0, 12).join('\n');
      const e = new Error(`Falló: ${comando.split(' --')[0]}${causa ? `\n${causa}` : ''}`);
      e.salida = ultimas.join('\n');
      mal(e);
    });
  });
}

async function prepararCopiaApp(dir, log) {
  for (const d of [APP_FUENTE, join(APP_FUENTE, 'rayfin', 'functions')]) {
    if (!existsSync(join(d, 'node_modules'))) {
      log(`Instalando las dependencias de la app en ${relative(RAIZ, d)} (solo la primera vez, unos minutos)...`);
      await ejecutar('npm ci --no-audit --no-fund', d, log);
    }
  }
  const destino = join(dir, 'app');
  cpSync(APP_FUENTE, destino, {
    recursive: true,
    filter: (src) => {
      const rel = relative(APP_FUENTE, src).replace(/\\/g, '/');
      const base = rel.split('/').at(-1);
      if (EXCLUIR.includes(base) || rel === 'public/marca' || rel.startsWith('rayfin/functions/dist')) return false;
      return !/^rayfin\/\.env/.test(rel);
    },
  });
  // El enlace se rehace siempre hacia las dependencias de esta version: uno de una corrida anterior apunta a otra
  // carpeta de npx (con la tooling vieja) o a una que ya no existe (y existsSync lo da por inexistente).
  for (const rel of ['node_modules', 'rayfin/functions/node_modules']) {
    const enlace = join(destino, rel);
    let previo = null;
    try { previo = lstatSync(enlace); } catch { /* no existe */ }
    if (previo?.isSymbolicLink()) rmSync(enlace, { force: true });
    if (!previo || previo.isSymbolicLink()) symlinkSync(join(APP_FUENTE, rel), enlace, 'junction');
  }
  return destino;
}

function escribirEnvApp(destino, valores) {
  const ruta = join(destino, 'rayfin', '.env');
  const lineas = existsSync(ruta) ? readFileSync(ruta, 'utf8').split(/\r?\n/).filter((l) => l && !/^INT_/.test(l)) : [];
  for (const [k, v] of Object.entries(valores)) if (v) lineas.push(`${k}=${v}`);
  writeFileSync(ruta, `${lineas.join('\n')}\n`);
}

/** Clave con que Rayfin registra un workspace en .deployments.json ("WS-SignarData-SBX" -> "ws-signardata-sbx"). */
const claveRayfin = (nombre) => nombre.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** App del workspace con ese nombre y si el registro local de la instalacion ya la conoce. */
async function estadoApp(fabric, ws, nombreItem, nombreInstalacion) {
  const item = (await fabric.lista(`/workspaces/${ws}/items?type=AppBackend`)).find((i) => i.displayName === nombreItem);
  const ruta = join(dirInstalacion(nombreInstalacion), 'app', 'rayfin', '.deployments.json');
  const registro = existsSync(ruta) ? JSON.parse(readFileSync(ruta, 'utf8')) : { deployments: {} };
  const registrada = Object.values(registro.deployments ?? {}).some((d) => d.fabricWorkspaceId === ws && d.fabricItemId === item?.id);
  return { item, registrada, ruta, registro };
}

/**
 * Una app que existe en el workspace pero no en el registro local (instalacion anterior que fallo despues de crearla,
 * o corrida desde otra carpeta) se adopta: se registra para que rayfin up la actualice en lugar de intentar crearla.
 */
async function adoptarApp(fabric, ws, nombreItem, nombreInstalacion, tenant, log) {
  const { item, registrada, ruta, registro } = await estadoApp(fabric, ws, nombreItem, nombreInstalacion);
  if (!item || registrada) return;
  const clave = claveRayfin((await fabric.call('GET', `/workspaces/${ws}`)).displayName);
  registro.deployments = { ...registro.deployments, [clave]: {
    fabricItemId: item.id, itemName: nombreItem, fabricWorkspaceId: ws, fabricTenantId: tenant, deployedAt: new Date().toISOString(),
  } };
  registro.active = clave;
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, `${JSON.stringify(registro, null, 2)}\n`);
  log(`La app ${nombreItem} ya existe en el workspace (de una instalación anterior): se actualiza en lugar de crearla.`);
}

async function desplegarApp(ctx, token, tenant) {
  const { fabric, cfg, log } = ctx;
  const ws = cfg.workspace_id;
  const app = cfg.app;
  const dir = dirInstalacion(ctx.nombre);
  const absoluta = (ruta) => (!ruta ? '' : isAbsolute(ruta) ? ruta : resolve(dir, ruta));
  const endpointLog = async (workspace) => {
    const lh = (await fabric.lista(`/workspaces/${workspace}/items?type=Lakehouse`)).find((i) => i.displayName === cfg.lh_control);
    if (!lh) throw new Error(`No se encontro ${cfg.lh_control} en el workspace ${workspace}`);
    const id = (await fabric.call('GET', `/workspaces/${workspace}/lakehouses/${lh.id}`)).properties?.sqlEndpointProperties?.id;
    if (!id) throw new Error(`${cfg.lh_control} todavia no tiene SQL endpoint: reintentar en unos minutos`);
    return id;
  };
  // Monitoreo lee el log de DEV y de PROD; sin el otro workspace, los dos conectores apuntan a este.
  let otro = app.workspace_otro_ambiente || ws;
  let endpointOtro = null;
  if (otro !== ws) {
    try {
      endpointOtro = await endpointLog(otro);
    } catch (e) {
      ctx.aviso(`No se puede leer el log del otro ambiente (${e.message}). Monitoreo muestra solo este; volver a `
        + 'correr el instalador cuando el otro ambiente este instalado.');
      otro = ws;
    }
  }
  const logs = {
    [cfg.ambiente]: { ws, endpoint: await endpointLog(ws) },
    [cfg.ambiente === 'PROD' ? 'DEV' : 'PROD']: { ws: otro, endpoint: endpointOtro },
  };
  for (const l of Object.values(logs)) l.endpoint ??= logs[cfg.ambiente].endpoint;

  const destino = await prepararCopiaApp(dir, log);
  await adoptarApp(fabric, ws, app.nombre_item, ctx.nombre, tenant, log);
  const registro = join(destino, 'rayfin', '.deployments.json');
  const urlActual = () => {
    if (!existsSync(registro)) return '';
    const d = JSON.parse(readFileSync(registro, 'utf8')).deployments ?? {};
    return Object.values(d).find((x) => x.fabricWorkspaceId === ws && x.hostingUrl)?.hostingUrl ?? '';
  };
  const m = app.marca ?? {};
  const desplegar = async () => {
    escribirEnvApp(destino, {
      INT_ADMIN_EMAILS: app.admins, INT_APP_URL: urlActual(),
      INT_LOG_DEV_WORKSPACE_ID: logs.DEV.ws, INT_LOG_DEV_SQL_ENDPOINT_ID: logs.DEV.endpoint,
      INT_LOG_PROD_WORKSPACE_ID: logs.PROD.ws, INT_LOG_PROD_SQL_ENDPOINT_ID: logs.PROD.endpoint,
      INT_MARCA_NOMBRE: m.nombre, INT_MARCA_LOGO: absoluta(m.logo), INT_MARCA_ICONO: absoluta(m.icono),
      INT_MARCA_COLOR_PRIMARIO: m.color_primario, INT_MARCA_COLOR_ACENTO: m.color_acento,
      INT_MARCA_COLOR_TEXTO: m.color_texto, INT_MARCA_FUENTE: m.fuente,
    });
    await ejecutar('node scripts/configurar-instalacion.mjs', destino, log);
    try {
      await ejecutar(`npx rayfin up --workspace-id ${ws} --item-name ${app.nombre_item} --yes`, destino, log,
        { RAYFIN_TOKEN: await token(), RAYFIN_TENANT_ID: tenant, RAYFIN_WORKSPACE_ID: ws });
    } catch (e) {
      if (!/\b409\b|conflict/i.test(e.salida ?? '')) throw e;
      throw new Error(`${e.message}\nFabric rechazó el nombre ${app.nombre_item}: si se borró hace poco una app con ese nombre, `
        + 'Fabric lo reserva un tiempo. Esperar o usar otro nombre para la app.');
    }
  };
  const antes = urlActual();
  log('Desplegando la app...');
  await desplegar();
  // La primera vez la URL de la app recien se conoce despues de desplegar, y el login la necesita.
  if (urlActual() && urlActual() !== antes) {
    log('Segundo despliegue con la URL de la app (la necesita el login)…');
    await desplegar();
  }

  // La app va a su subcarpeta (rayfin up no permite elegirla). Se mueve el item principal (AppBackend): la base de
  // datos, la API GraphQL y las funciones son hijos y se mueven con el.
  const carpeta = await fabric.carpeta(ws, [cfg.carpeta, SUB.app].filter(Boolean).join('/'));
  const items = await fabric.lista(`/workspaces/${ws}/items`);
  const principal = items.find((i) => i.displayName === app.nombre_item && i.type === 'AppBackend');
  if (principal && principal.folderId !== carpeta) {
    await fabric.call('POST', `/workspaces/${ws}/items/${principal.id}/move`, { targetFolderId: carpeta })
      .catch((e) => ctx.aviso(`No se pudo mover la app a ${SUB.app}: ${e.message.slice(0, 200)}`));
  }
  const base = items.find((i) => i.displayName === app.nombre_item && i.type === 'SQLDatabase');
  if (!base) throw new Error(`No se encontro la base de datos ${app.nombre_item} de la app`);
  return { url: urlActual(), baseDatosId: base.id };
}

/**
 * Prueba de humo: el mantenimiento en simulacion ejercita pipeline, notebooks, identidades y la lectura de las tablas de
 * la app. La lanza el instalador cuando nb_int_deploy ya termino: lanzada desde adentro pediria una segunda sesion de
 * Spark, y en capacidades chicas (F2) quedaria esperando a la primera.
 */
async function probar(fabric, cfg, log) {
  const pl = (await fabric.lista(`/workspaces/${cfg.workspace_id}/items?type=DataPipeline`)).find((i) => i.displayName === 'pl_int_mantenimiento');
  if (!pl) throw new Error('No se encontro pl_int_mantenimiento para la prueba');
  log('Prueba de humo: mantenimiento en simulación (pipeline, notebooks e identidades)…');
  const j = await fabric.correrJob(cfg.workspace_id, pl.id, 'Pipeline', { dry_run: '1' });
  if (j.status !== 'Completed') {
    throw new Error(`La prueba de humo (pl_int_mantenimiento en simulación) terminó ${j.status}: `
      + `${j.failureReason?.message ?? 'ver la corrida en Fabric'}`.slice(0, 1500));
  }
  log('Prueba de humo OK.');
  return 'Completed';
}

/**
 * Prueba real de las conexiones del integrador: un pipeline minimo usa cada una (una actividad de notebook con la
 * conexion Notebook sobre una notebook de Python vacia, sin Spark, y una invocacion a un pipeline vacio con la conexion
 * FabricDataPipelines). Que existan y sean del tipo correcto no alcanza: tienen que autenticar. Devuelve filas del plan.
 */
async function verificarConexiones(fabric, cfg, log) {
  const ws = cfg.workspace_id;
  const conexiones = await fabric.lista('/connections');
  const id = (nombre) => conexiones.find((c) => c.displayName === nombre)?.id;
  const idPipelines = id(cfg.conexion_pipelines);
  const idNotebook = cfg.conexion_notebook ? id(cfg.conexion_notebook) : null;
  // Si no existen, el plan de nb_int_deploy ya las marca como conflicto.
  if (!idPipelines || (cfg.conexion_notebook && !idNotebook)) return [];
  log('Probando las conexiones (un pipeline mínimo que usa cada una)…');
  const carpeta = await fabric.carpeta(ws, [cfg.carpeta, SUB.despliegue].filter(Boolean).join('/'));
  const vacio = await fabric.crearOActualizar(ws, 'pl_int_vacio', 'DataPipeline', carpeta, definicionPipeline({
    properties: { description: 'Pipeline vacio: lo invoca pl_int_verificar para probar la conexion FabricDataPipelines.',
      activities: [{ name: 'Esperar', type: 'Wait', dependsOn: [], typeProperties: { waitTimeInSeconds: 1 } }] },
  }));
  const actividades = [{
    name: 'Conexion FabricDataPipelines', type: 'InvokePipeline', dependsOn: [], policy: { timeout: '0.00:15:00', retry: 0 },
    typeProperties: { waitOnCompletion: true, operationType: 'InvokeFabricPipeline', pipelineId: vacio, workspaceId: ws, parameters: {} },
    externalReferences: { connection: idPipelines },
  }];
  if (idNotebook) {
    const nb = await fabric.crearOActualizar(ws, 'nb_int_verificar', 'Notebook', carpeta,
      definicionNotebookPython('# La corre pl_int_verificar para probar la conexion Notebook.\nprint("ok")\n'));
    actividades.push({
      name: 'Conexion Notebook', type: 'TridentNotebook', dependsOn: [], policy: { timeout: '0.00:20:00', retry: 0 },
      typeProperties: { notebookId: nb, workspaceId: ws, parameters: {} },
      externalReferences: { connection: idNotebook },
    });
  }
  const pl = await fabric.crearOActualizar(ws, 'pl_int_verificar', 'DataPipeline', carpeta, definicionPipeline({
    properties: { description: 'Prueba de las conexiones del integrador (la corre el instalador al armar el plan).', activities: actividades },
  }));
  const job = await fabric.correrJob(ws, pl, 'Pipeline', null, 30);
  const corridas = (await fabric.call('POST', `/workspaces/${ws}/datapipelines/pipelineruns/${job.id}/queryactivityruns`,
    { filters: [], lastUpdatedAfter: '2020-01-01T00:00:00Z', lastUpdatedBefore: '2100-01-01T00:00:00Z' })).value ?? [];
  return actividades.map((a) => {
    const nombre = a.name === 'Conexion Notebook' ? cfg.conexion_notebook : cfg.conexion_pipelines;
    const r = corridas.find((c) => c.activityName === a.name);
    const ok = r?.status === 'Succeeded';
    return {
      objeto: nombre, tipo: 'Conexión', accion: ok ? 'verificada' : 'conflicto',
      detalle: ok ? 'probada: autentica y ejecuta'
        : `no funciona: ${(r?.error?.message ?? job.failureReason?.message ?? `la prueba terminó ${job.status}`).slice(0, 400)}`,
    };
  });
}

/** Archivos que la app necesita para desplegarse (rayfin up los exige); si falta alguno, el paquete esta incompleto. */
function filasPaqueteApp() {
  const requeridos = ['package.json', 'rayfin/rayfin.yml', 'rayfin/functions/package.json', 'rayfin/functions/host.json',
    'rayfin/functions/src/function_app.ts'];
  const faltan = requeridos.filter((r) => !existsSync(join(APP_FUENTE, r)));
  return faltan.length
    ? [{ objeto: 'app_integrador', tipo: 'Paquete', accion: 'conflicto', detalle: `paquete incompleto, falta ${faltan.join(', ')}: usar otra versión del instalador` }]
    : [];
}

/** Como probar, pero sin cortar la instalacion: lo ya instalado queda; se informa y se puede repetir. */
async function probarSinCortar(fabric, cfg, amb, ctx) {
  const log = amb ? conPrefijo(ctx, amb) : ctx.log;
  try {
    await probar(fabric, cfg, log);
    return { ambiente: amb ?? cfg.ambiente, ok: true };
  } catch (e) {
    log(`La prueba de humo falló: ${e.message}`, 'aviso');
    return { ambiente: amb ?? cfg.ambiente, ok: false, error: e.message };
  }
}

/** Repite solo la prueba de humo en los workspaces de la instalacion (despues de corregir, por ejemplo, una conexion). */
export async function repetirPrueba(ctx) {
  ctx.fabric ??= new Fabric(ctx.sesion.token);
  ctx.etapa('Prueba de humo');
  const ambientes = esDoble(ctx.cfg) ? ['PROD', 'DEV'] : [null];
  return Promise.all(ambientes.map((amb) => probarSinCortar(ctx.fabric, amb ? cfgAmbiente(ctx.cfg, amb) : ctx.cfg, amb, ctx)));
}

/**
 * Carga en la base de la app los ambientes que el instalador ya conoce (workspace y Key Vault con los nombres de los
 * secretos del service principal), para que la app quede lista sin pasar por Ambientes. Si el ambiente ya existe,
 * actualiza esos datos y no toca el resto (ultima verificacion o aplicacion). Usa la misma conexion SQL que rayfin up.
 */
export async function cargarAmbientes(ctx, appWs, baseId, ambientes, { tabla = 'dbo.Ambientes' } = {}) {
  const info = (await ctx.fabric.call('GET', `/workspaces/${appWs}/sqlDatabases/${baseId}`)).properties ?? {};
  const [servidor, puerto] = String(info.serverFqdn ?? '').split(',');
  if (!servidor || !info.databaseName) throw new Error('no se encontró la conexión de la base de la app');
  const token = await ctx.sesion.tokenPara('https://database.windows.net/.default');
  const filas = await Promise.all(ambientes.map(async (a) => ({
    ...a, nombre_workspace: (await ctx.fabric.call('GET', `/workspaces/${a.workspace_id}`)).displayName,
  })));
  await sqlEjecutar({ servidor, puerto: Number(puerto) || 1433, base: info.databaseName, token }, async (correr) => {
    for (const f of filas) {
      await correr(`
        IF EXISTS (SELECT 1 FROM ${tabla} WHERE ambiente = @ambiente)
          UPDATE ${tabla} SET workspace_id = @workspace_id, nombre_workspace = @nombre_workspace, kv_url = @kv_url,
            secreto_client_id = @secreto_client_id, secreto_client_secret = @secreto_client_secret,
            secreto_tenant = @secreto_tenant, modificado_por = @usuario, modificado_en = SYSUTCDATETIME()
          WHERE ambiente = @ambiente
        ELSE
          INSERT INTO ${tabla} (ambiente, workspace_id, nombre_workspace, kv_url, secreto_client_id, secreto_client_secret,
            secreto_tenant, modificado_por, modificado_en)
          VALUES (@ambiente, @workspace_id, @nombre_workspace, @kv_url, @secreto_client_id, @secreto_client_secret,
            @secreto_tenant, @usuario, SYSUTCDATETIME())`, {
        ambiente: f.ambiente, workspace_id: f.workspace_id, nombre_workspace: f.nombre_workspace ?? null,
        kv_url: f.kv_url || null, secreto_client_id: f.secreto_client_id || null, secreto_client_secret: f.secreto_client_secret || null,
        secreto_tenant: f.secreto_tenant || null, usuario: ctx.sesion.usuario ?? 'instalador',
      });
    }
  });
  return filas.map((f) => f.ambiente);
}

/** Abre una conexion a la base (token de Entra ID), corre fn(correr) y la cierra. correr(sql, parametros string). */
export async function sqlEjecutar({ servidor, puerto = 1433, base, token }, fn) {
  const { Connection, Request, TYPES } = await import('tedious');
  const conexion = new Connection({
    server: servidor,
    authentication: { type: 'azure-active-directory-access-token', options: { token } },
    // La base de una app de Fabric se pausa sola: la primera conexion puede tardar en despertarla.
    options: { database: base, port: puerto, encrypt: true, connectTimeout: 120_000, requestTimeout: 120_000 },
  });
  await new Promise((ok, mal) => conexion.connect((e) => (e ? mal(e) : ok())));
  const correr = (sql, parametros = {}) => new Promise((ok, mal) => {
    const filas = [];
    const pedido = new Request(sql, (e) => (e ? mal(e) : ok(filas)));
    for (const [k, v] of Object.entries(parametros)) pedido.addParameter(k, TYPES.NVarChar, v);
    pedido.on('row', (cols) => filas.push(Object.fromEntries(cols.map((c) => [c.metadata.colName, c.value]))));
    conexion.execSql(pedido);
  });
  try {
    return await fn(correr);
  } finally {
    conexion.close();
  }
}

/** Datos del ambiente para la app: el workspace y donde estan los secretos del service principal. */
const ambienteDe = (cfg) => ({
  ambiente: cfg.ambiente, workspace_id: cfg.workspace_id, kv_url: cfg.sp_kv_url, secreto_client_id: cfg.sp_secreto_client_id,
  secreto_client_secret: cfg.sp_secreto_client_secret, secreto_tenant: cfg.sp_secreto_tenant,
});

/** Carga los ambientes en la app sin cortar la instalacion: si falla, queda el aviso para cargarlos a mano. */
async function cargarAmbientesSinCortar(ctx, appWs, baseId, ambientes) {
  try {
    const hechos = await cargarAmbientes(ctx, appWs, baseId, ambientes);
    ctx.log(`Ambientes cargados en la app: ${hechos.join(', ')}.`);
    return hechos;
  } catch (e) {
    ctx.aviso(`No se pudieron cargar los ambientes en la app (${String(e.message).slice(0, 300)}): cargarlos en la app, `
      + `página Ambientes (${ambientes.map((a) => a.ambiente).join(' y ')}).`);
    return [];
  }
}

/** Base de datos de la app instalada en otro workspace (la de PROD, para un integrador de DEV). */
async function enlaceAppExterna(fabric, externa) {
  const nombreItem = externa.nombre_item || 'app_int_integrador';
  const bases = await fabric.lista(`/workspaces/${externa.workspace_id}/items?type=SQLDatabase`);
  const base = bases.find((i) => i.displayName === nombreItem);
  if (!base) {
    throw new Error(`No se encontro la base de datos de la app ${nombreItem} en el workspace ${externa.workspace_id}: `
      + 'instalar primero el ambiente que lleva la app');
  }
  return { app_workspace_id: externa.workspace_id, app_base_datos_id: base.id };
}

// ---------------------------------------------------------------- Flujo

export const AMBIENTES = ['PROD', 'DEV', 'DEV_PROD'];
const esDoble = (cfg) => cfg.ambiente === 'DEV_PROD';

/**
 * Configuracion efectiva de un ambiente. En DEV_PROD la instalacion lleva los dos workspaces: PROD tiene la app y ve
 * el log de DEV; DEV no tiene app y lee las tablas de la de PROD. Las conexiones de DEV, si estan vacias, son las de PROD.
 */
export function cfgAmbiente(cfg, amb) {
  if (!esDoble(cfg)) return cfg;
  const c = structuredClone(cfg);
  for (const k of ['workspace_id_dev', 'conexion_pipelines_dev', 'conexion_notebook_dev']) delete c[k];
  if (amb === 'PROD') {
    c.ambiente = 'PROD';
    c.app = { ...c.app, instalar: 's', workspace_otro_ambiente: cfg.workspace_id_dev };
  } else {
    c.ambiente = 'DEV';
    c.workspace_id = cfg.workspace_id_dev;
    c.conexion_pipelines = cfg.conexion_pipelines_dev || cfg.conexion_pipelines;
    c.conexion_notebook = cfg.conexion_notebook_dev || cfg.conexion_notebook;
    c.app = { instalar: 'n' };
    c.app_externa = { workspace_id: cfg.workspace_id, nombre_item: cfg.app?.nombre_item };
  }
  return c;
}

/** Log con el ambiente adelante, para distinguir las dos ramas que corren en paralelo. */
const conPrefijo = (ctx, amb) => (t, tipo) => ctx.log(`[${amb}] ${t}`, tipo);

/**
 * La identidad del workspace de DEV lee, por los shortcuts app_*, la base de la app que esta en PROD: necesita un rol
 * en el workspace de PROD. Devuelve { id, rol } (rol null = no tiene) o null si DEV no tiene identidad.
 */
async function accesoDevAProd(fabric, cfg) {
  const wi = (await fabric.call('GET', `/workspaces/${cfg.workspace_id_dev}`)).workspaceIdentity;
  if (!wi?.servicePrincipalId) return null;
  const roles = await fabric.lista(`/workspaces/${cfg.workspace_id}/roleAssignments`);
  const r = roles.find((x) => (x.principal?.id ?? '').toLowerCase() === wi.servicePrincipalId.toLowerCase());
  return { id: wi.servicePrincipalId, rol: r?.role ?? null };
}

/**
 * ctx: { nombre, cfg, sesion, log(texto, tipo?), etapa(titulo), aviso(texto) }. Agrega ctx.fabric.
 * Sube nb_int_deploy, la corre en modo plan y devuelve { plId, plan } (plan.estado PLAN o CONFLICTOS).
 * En DEV_PROD planifica los dos workspaces en paralelo: plId es { PROD, DEV } y cada fila del plan lleva su ambiente.
 */
/** Fila del plan para la app: se crea, se actualiza o se adopta la que dejo una instalacion anterior. */
async function filaApp(ctx, cfg) {
  const { item, registrada } = await estadoApp(ctx.fabric, cfg.workspace_id, cfg.app.nombre_item, ctx.nombre);
  if (!item) return { objeto: cfg.app.nombre_item, tipo: 'App', accion: 'crear', detalle: 'se despliega con Rayfin' };
  return { objeto: cfg.app.nombre_item, tipo: 'App', accion: 'actualizar',
    detalle: registrada ? 'ya instalada por esta instalación' : 'ya existe (de una instalación anterior): se adopta y se actualiza' };
}

export async function planificar(ctx) {
  ctx.fabric ??= new Fabric(ctx.sesion.token);
  // El zip no se guarda en la configuracion: cada version del instalador usa su release.
  ctx.paquete = ctx.cfg.paquete || (await paquete(ctx.log));
  ctx.etapa('Revisión');
  const conApp = esDoble(ctx.cfg) || ctx.cfg.app?.instalar === 's';
  // Cada rama: plan de nb_int_deploy y, con su sesion de Spark ya liberada, la prueba real de las conexiones.
  const rama = async (amb, c, log) => {
    log('Subiendo nb_int_deploy al workspace...');
    const plId = await prepararDespliegue(ctx.fabric, c);
    log('Corriendo la revisión en Fabric (arranca una sesión de Spark)...');
    const plan = await correrDeploy(ctx.fabric, c, plId, 'plan', { paquete: ctx.paquete });
    const conexiones = await verificarConexiones(ctx.fabric, c, log);
    return { amb, plId, plan, conexiones };
  };
  const ramas = esDoble(ctx.cfg)
    ? await Promise.all(['PROD', 'DEV'].map((amb) => rama(amb, cfgAmbiente(ctx.cfg, amb), conPrefijo(ctx, amb))))
    : [await rama(null, ctx.cfg, ctx.log)];
  const conAmbiente = (fila, amb) => (amb ? { ...fila, ambiente: amb } : fila);
  const filas = ramas.flatMap((r) => [...(r.plan.plan ?? []), ...r.conexiones].map((p) => conAmbiente(p, r.amb)));
  const avisos = ramas.flatMap((r) => (r.plan.avisos ?? [])
    .filter((a) => !(esDoble(ctx.cfg) && a.startsWith('Sin app_workspace_id')))
    .map((a) => (r.amb ? `[${r.amb}] ${a}` : a)));
  if (esDoble(ctx.cfg)) {
    const acceso = await accesoDevAProd(ctx.fabric, ctx.cfg);
    if (!acceso) {
      filas.push({ ambiente: 'DEV', objeto: 'identidad del workspace', tipo: 'Identidad', accion: 'conflicto',
        detalle: 'el workspace de DEV no tiene identidad: crearla en Workspace settings → Workspace identity' });
    } else {
      filas.push({ ambiente: 'PROD', objeto: 'identidad del workspace de DEV', tipo: 'Identidad',
        accion: acceso.rol ? 'usar existente' : 'asignar Viewer',
        detalle: acceso.rol ? `rol ${acceso.rol}` : 'lee la base de la app de PROD (shortcuts app_* de DEV); con Viewer ve los items de PROD' });
    }
  }
  if (conApp) {
    const cfgApp = cfgAmbiente(ctx.cfg, 'PROD');
    const amb = esDoble(ctx.cfg) ? 'PROD' : null;
    for (const f of [await filaApp(ctx, cfgApp), ...filasPaqueteApp()]) filas.push(conAmbiente(f, amb));
  }
  const conflictos = filas.some((p) => p.accion === 'conflicto');
  return {
    plId: esDoble(ctx.cfg) ? Object.fromEntries(ramas.map((r) => [r.amb, r.plId])) : ramas[0].plId,
    plan: { estado: conflictos ? 'CONFLICTOS' : 'PLAN', version: ramas[0].plan.version, plan: filas, avisos },
  };
}

/**
 * Aplica el plan, despliega la app y la enlaza. opciones: { sinApp, prueba } (prueba: correr el mantenimiento en
 * simulacion; por defecto, solo en la primera instalacion). Devuelve el resumen.
 */
export async function aplicar(ctx, plId, opciones = {}) {
  const avisos = [];
  const aviso = ctx.aviso;
  ctx.aviso = (t) => { avisos.push(t); aviso(t); };
  const etapa = ctx.etapa;
  ctx.etapa = (t) => { ctx.etapaActual = t; etapa(t); };
  const r = esDoble(ctx.cfg) ? await aplicarDoble(ctx, plId, opciones) : await aplicarUno(ctx, plId, opciones);
  return { ...r, avisos };
}

async function aplicarUno(ctx, plId, { sinApp = false, prueba } = {}) {
  const { cfg, fabric } = ctx;
  const pruebas = [];
  const conPrueba = prueba ?? !cfg.app_base_datos_id;

  ctx.etapa('Integrador');
  let enlaceApp = cfg.app_base_datos_id ? { app_workspace_id: cfg.workspace_id, app_base_datos_id: cfg.app_base_datos_id } : {};
  if (cfg.app?.instalar === 'n' && cfg.app_externa?.workspace_id) enlaceApp = await enlaceAppExterna(fabric, cfg.app_externa);
  ctx.log('Creando o actualizando lakehouses, environments, notebooks y pipelines...');
  let r = await correrDeploy(fabric, cfg, plId, 'aplicar', { paquete: ctx.paquete, ...enlaceApp, prueba: '0' });
  ctx.log(`Resultado: ${JSON.stringify(r.resultado)}`);
  let enlazado = !!enlaceApp.app_base_datos_id;
  let probar_ = enlazado && conPrueba;

  let app = null;
  if (cfg.app?.instalar === 's' && !sinApp) {
    ctx.etapa('App');
    app = await desplegarApp(ctx, ctx.sesion.token, ctx.sesion.tenant);
    if (app.baseDatosId !== cfg.app_base_datos_id) {
      cfg.app_base_datos_id = app.baseDatosId;
      guardarConfig(ctx.nombre, cfg);
      ctx.etapa('Enlace con la app y prueba');
      ctx.log('Creando los shortcuts hacia la base de la app…');
      r = await correrDeploy(fabric, cfg, plId, 'enlazar', { paquete: ctx.paquete, app_workspace_id: cfg.workspace_id, app_base_datos_id: app.baseDatosId, prueba: '0' });
      ctx.log(`Resultado: ${JSON.stringify(r.resultado)}`);
      enlazado = true;
      probar_ = true;
    }
  }
  // La app queda lista: con el ambiente cargado (si no, la app no muestra lo de DEV ni sabe qué workspace usar).
  let ambientes = [];
  if (app) ambientes = await cargarAmbientesSinCortar(ctx, cfg.workspace_id, app.baseDatosId, [ambienteDe(cfg)]);
  else if (enlaceApp.app_base_datos_id && cfg.app?.instalar === 'n') {
    ambientes = await cargarAmbientesSinCortar(ctx, enlaceApp.app_workspace_id, enlaceApp.app_base_datos_id, [ambienteDe(cfg)]);
  }
  if (probar_) {
    if (ctx.etapaActual !== 'Enlace con la app y prueba') ctx.etapa('Prueba de humo');
    pruebas.push(await probarSinCortar(fabric, cfg, null, ctx));
  } else if (conPrueba && !enlazado) {
    ctx.aviso('Prueba de humo omitida: el integrador todavía no está enlazado con una app.');
  }
  for (const a of r.avisos ?? []) ctx.aviso(a);
  return { version: r.version, ambiente: cfg.ambiente, carpeta: cfg.carpeta, app: app?.url ?? null, pruebas, ambientes };
}

/** DEV y PROD en una pasada: integradores en paralelo, la app una vez (con los dos logs) y el enlace de los dos. */
async function aplicarDoble(ctx, plId, { sinApp = false, prueba } = {}) {
  const { cfg, fabric } = ctx;
  const pruebas = [];
  const conPrueba = prueba ?? !cfg.app_base_datos_id;
  const ambos = (fn) => Promise.all(['PROD', 'DEV'].map((amb) => fn(amb, cfgAmbiente(cfg, amb), conPrefijo(ctx, amb))));
  const avisosDeploy = [];

  ctx.etapa('Integrador en PROD y DEV');
  const enlace = cfg.app_base_datos_id ? { app_workspace_id: cfg.workspace_id, app_base_datos_id: cfg.app_base_datos_id } : {};
  let r = await ambos(async (amb, c, log) => {
    log('Creando o actualizando lakehouses, environments, notebooks y pipelines...');
    const res = await correrDeploy(fabric, c, plId[amb], 'aplicar', { paquete: ctx.paquete, ...enlace, prueba: '0' });
    log(`Resultado: ${JSON.stringify(res.resultado)}`);
    return res;
  });
  const acceso = await accesoDevAProd(fabric, cfg);
  if (acceso && !acceso.rol) {
    await fabric.call('POST', `/workspaces/${cfg.workspace_id}/roleAssignments`,
      { principal: { id: acceso.id, type: 'ServicePrincipal' }, role: 'Viewer' });
    ctx.log('Identidad del workspace de DEV: rol Viewer en el workspace de PROD.');
  }
  let enlazado = !!enlace.app_base_datos_id;
  let probar_ = enlazado && conPrueba;

  let app = null;
  if (!sinApp) {
    ctx.etapa('App');
    app = await desplegarApp({ ...ctx, cfg: cfgAmbiente(cfg, 'PROD') }, ctx.sesion.token, ctx.sesion.tenant);
    if (app.baseDatosId !== cfg.app_base_datos_id) {
      cfg.app_base_datos_id = app.baseDatosId;
      guardarConfig(ctx.nombre, cfg);
      ctx.etapa('Enlace con la app y prueba');
      r = await ambos(async (amb, c, log) => {
        log('Creando los shortcuts hacia la base de la app…');
        const res = await correrDeploy(fabric, c, plId[amb], 'enlazar',
          { paquete: ctx.paquete, app_workspace_id: cfg.workspace_id, app_base_datos_id: app.baseDatosId, prueba: '0' });
        log(`Resultado: ${JSON.stringify(res.resultado)}`);
        return res;
      });
      enlazado = true;
      probar_ = true;
    }
  }
  let ambientes = [];
  if (app) {
    ambientes = await cargarAmbientesSinCortar(ctx, cfg.workspace_id, app.baseDatosId,
      [ambienteDe(cfgAmbiente(cfg, 'PROD')), ambienteDe(cfgAmbiente(cfg, 'DEV'))]);
  }
  if (probar_) {
    if (ctx.etapaActual !== 'Enlace con la app y prueba') ctx.etapa('Prueba de humo');
    pruebas.push(...(await ambos((amb, c) => probarSinCortar(fabric, c, amb, ctx))));
  } else if (conPrueba && !enlazado) {
    ctx.aviso('Prueba de humo omitida: el integrador todavía no está enlazado con una app.');
  }
  ['PROD', 'DEV'].forEach((amb, i) => avisosDeploy.push(...(r[i].avisos ?? []).map((a) => `[${amb}] ${a}`)));
  for (const a of avisosDeploy) ctx.aviso(a);
  return { version: r[0].version, ambiente: 'DEV y PROD', carpeta: cfg.carpeta, app: app?.url ?? null, pruebas, ambientes };
}
