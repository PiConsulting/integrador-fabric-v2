#!/usr/bin/env node
/**
 * Instalador del integrador: integrador (notebook de despliegue en Fabric) + app (Rayfin) en un solo comando.
 *
 *   npm run instalar -- <nombre-instalacion> [--plan] [--sin-app] [--si] [--reconfigurar] [--prueba]
 *
 * La prueba de humo (mantenimiento en simulacion) corre siempre en la primera instalacion; en las actualizaciones,
 * solo con --prueba.
 *
 * - La configuracion de cada instalacion se guarda en instalaciones/<nombre>/instalacion.json (no se versiona).
 * - La app se despliega desde una copia propia en instalaciones/<nombre>/app/ (su .env, su registro de despliegues,
 *   su marca y sus administradores), asi varias instalaciones no se mezclan.
 * Requisitos: Node 20+ y un usuario con rol Admin en el workspace (ver README, seccion Instalacion).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

import { AzureCliCredential, ChainedTokenCredential, InteractiveBrowserCredential } from '@azure/identity';

import { Fabric, definicionNotebook, definicionPipeline } from './fabric.mjs';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP_FUENTE = join(RAIZ, 'app_integrador');
const VERSION = readFileSync(join(RAIZ, 'VERSION'), 'utf8').trim();
const REPO = 'https://github.com/PiConsulting/integrador-fabric-v2';
const SUB = { despliegue: '00_despliegue', app: '06_app' };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const args = process.argv.slice(2);
const nombre = args.find((a) => !a.startsWith('--'));
const flag = (f) => args.includes(f);
if (!nombre || !/^[a-z0-9][a-z0-9_-]*$/.test(nombre)) {
  console.error('Uso: npm run instalar -- <nombre-instalacion> [--plan] [--sin-app] [--si] [--reconfigurar]');
  console.error('El nombre identifica la instalacion (minusculas, numeros, - y _), por ejemplo empresa-prod.');
  process.exit(1);
}
const DIR = join(RAIZ, 'instalaciones', nombre);
const ARCHIVO = join(DIR, 'instalacion.json');
const INICIO = Date.now();
let inicioEtapa = INICIO;
const duracion = (ms) => `${Math.floor(ms / 60000)} min ${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')} s`;
/** Titulo de etapa; informa cuanto tardo la anterior. */
function titulo(t) {
  const ahora = Date.now();
  if (ahora - inicioEtapa > 1000 && inicioEtapa !== INICIO) console.log(`  (${duracion(ahora - inicioEtapa)})`);
  inicioEtapa = ahora;
  console.log(`\n=== ${t} ===`);
}

// ---------------------------------------------------------------- Configuracion

const PREGUNTAS = [
  ['workspace_id', 'Id del workspace donde se instala (GUID, se ve en la URL de Fabric)', '', (v) => GUID.test(v)],
  ['carpeta', 'Carpeta del workspace para los items nuevos (vacio = raiz)', 'Integrador'],
  ['ambiente', 'Ambiente (DEV o PROD)', 'PROD', (v) => ['DEV', 'PROD'].includes(v)],
  ['lh_bronze', 'Lakehouse Bronze (si existe se usa; si no, se crea)', 'lh_bronze'],
  ['lh_silver', 'Lakehouse Silver', 'lh_silver'],
  ['lh_control', 'Lakehouse de control del integrador', 'lh_int_control'],
  ['schema_staging', 'Esquema de staging en Bronze', 'stg'],
  ['conexion_pipelines', 'Conexion FabricDataPipelines con identidad del workspace', ''],
  ['conexion_notebook', 'Conexion Notebook con identidad del workspace (vacio = sin)', ''],
  ['sp_kv_url', 'Key Vault con los secretos del service principal (https://<kv>.vault.azure.net/)', ''],
  ['sp_secreto_client_id', 'Nombre del secreto con el client id del SP', ''],
  ['sp_secreto_client_secret', 'Nombre del secreto con el client secret del SP', ''],
  ['sp_secreto_tenant', 'Nombre del secreto con el tenant (vacio = el del workspace)', ''],
  ['hora_mantenimiento', 'Hora del mantenimiento diario (HH:mm, vacio = no programar)', '00:00'],
  ['zona_horaria', 'Zona horaria (IANA)', 'America/Argentina/Buenos_Aires'],
  ['zona_horaria_fabric', 'La misma zona, con el nombre de Windows', 'Argentina Standard Time'],
  ['app.instalar', 'Instalar la app (s/n)', 's', (v) => ['s', 'n'].includes(v)],
  ['app_externa.workspace_id', 'Workspace donde esta instalada la app de la empresa (vacio = sin app por ahora)', '',
    (v) => !v || GUID.test(v)],
  ['app_externa.nombre_item', 'Nombre del item de esa app', 'app_int_integrador'],
  ['app.nombre_item', 'Nombre del item de la app', 'app_int_integrador'],
  ['app.admins', 'Emails de los administradores de la app (separados por coma)', ''],
  ['app.workspace_otro_ambiente', 'Workspace del otro ambiente, para ver su log en Monitoreo (vacio = solo este)', '',
    (v) => !v || GUID.test(v)],
  ['app.marca.nombre', 'Marca: nombre (vacio = Integrador)', ''],
  ['app.marca.logo', 'Marca: ruta al logo (png/svg; vacio = sin logo)', ''],
  ['app.marca.icono', 'Marca: ruta al icono de la pestana (vacio = generico)', ''],
  ['app.marca.color_primario', 'Marca: color primario #rrggbb (vacio = azul)', ''],
  ['app.marca.color_acento', 'Marca: color de acento #rrggbb', ''],
  ['app.marca.color_texto', 'Marca: color de texto #rrggbb', ''],
  ['app.marca.fuente', 'Marca: fuente de Google Fonts (vacio = la del sistema)', ''],
];

const leer = (obj, clave) => clave.split('.').reduce((o, k) => o?.[k], obj);
function escribir(obj, clave, valor) {
  const partes = clave.split('.');
  let o = obj;
  for (const p of partes.slice(0, -1)) o = o[p] ??= {};
  o[partes.at(-1)] = valor;
}

async function configuracion() {
  const previa = existsSync(ARCHIVO) ? JSON.parse(readFileSync(ARCHIVO, 'utf8')) : null;
  if (previa && !flag('--reconfigurar')) return previa;
  const cfg = previa ?? {};
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`Configuracion de la instalacion "${nombre}" (Enter = valor entre corchetes).`);
  for (const [clave, texto, porDefecto, valido] of PREGUNTAS) {
    if (clave.startsWith('app.') && clave !== 'app.instalar' && leer(cfg, 'app.instalar') === 'n') continue;
    // Sin app propia (por ejemplo DEV), el integrador lee las tablas de la app instalada en otro workspace.
    if (clave.startsWith('app_externa.') && leer(cfg, 'app.instalar') !== 'n') continue;
    if (clave === 'app_externa.nombre_item' && !leer(cfg, 'app_externa.workspace_id')) continue;
    const actual = leer(cfg, clave) ?? porDefecto;
    for (;;) {
      const v = ((await rl.question(`  ${texto} [${actual}]: `)).trim() || actual).trim();
      if (!valido || valido(v)) {
        escribir(cfg, clave, v);
        break;
      }
      console.log('    Valor invalido.');
    }
  }
  rl.close();
  mkdirSync(DIR, { recursive: true });
  writeFileSync(ARCHIVO, `${JSON.stringify(cfg, null, 2)}\n`);
  console.log(`Guardada en ${relative(RAIZ, ARCHIVO)}`);
  return cfg;
}

async function confirmar(pregunta) {
  if (flag('--si')) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const r = (await rl.question(`${pregunta} (s/n): `)).trim().toLowerCase();
  rl.close();
  return r === 's';
}

// ---------------------------------------------------------------- Integrador (nb_int_deploy)

const PARAMETROS_DEPLOY = ['modo', 'paquete', 'ambiente', 'carpeta', 'lh_bronze', 'lh_silver', 'lh_control',
  'schema_staging', 'zona_horaria', 'zona_horaria_fabric', 'conexion_pipelines', 'conexion_notebook', 'sp_kv_url',
  'sp_secreto_client_id', 'sp_secreto_client_secret', 'sp_secreto_tenant', 'app_workspace_id', 'app_base_datos_id',
  'hora_mantenimiento', 'prueba', 'permitir_staging_con_tablas'];

async function paquete() {
  const tag = `${REPO}/archive/refs/tags/v${VERSION}.zip`;
  const r = await fetch(tag, { method: 'HEAD', redirect: 'follow' });
  if (r.ok) return tag;
  console.log(`  (no existe el release v${VERSION}: se usa la rama main del repo)`);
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

function mostrarPlan(r) {
  for (const p of r.plan ?? []) {
    console.log(`  ${p.accion.padEnd(28)} ${p.tipo.padEnd(16)} ${p.objeto.padEnd(28)} ${p.detalle ?? ''}`);
  }
  for (const a of r.avisos ?? []) console.log(`  AVISO: ${a}`);
}

// ---------------------------------------------------------------- App (Rayfin)

const EXCLUIR = ['node_modules', 'dist', '.temp', '.env.local', 'tsconfig.tsbuildinfo', '.deployments.json',
  'marca.generated.ts', 'marca.generated.json', 'admins.config.ts'];

function ejecutar(comando, cwd, env = {}) {
  const r = spawnSync(comando, { cwd, shell: true, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`Fallo: ${comando} (en ${relative(RAIZ, cwd) || '.'})`);
}

function prepararCopiaApp() {
  for (const dir of [APP_FUENTE, join(APP_FUENTE, 'rayfin', 'functions')]) {
    if (!existsSync(join(dir, 'node_modules'))) {
      console.log(`  Instalando dependencias en ${relative(RAIZ, dir)} (una sola vez)...`);
      ejecutar('npm ci --no-audit --no-fund', dir);
    }
  }
  const destino = join(DIR, 'app');
  cpSync(APP_FUENTE, destino, {
    recursive: true,
    filter: (src) => {
      const rel = relative(APP_FUENTE, src).replace(/\\/g, '/');
      const base = rel.split('/').at(-1);
      if (EXCLUIR.includes(base) || rel === 'public/marca' || rel.startsWith('rayfin/functions/dist')) return false;
      return !/^rayfin\/\.env/.test(rel);
    },
  });
  for (const rel of ['node_modules', 'rayfin/functions/node_modules']) {
    const enlace = join(destino, rel);
    if (!existsSync(enlace)) symlinkSync(join(APP_FUENTE, rel), enlace, 'junction');
  }
  return destino;
}

function escribirEnvApp(destino, valores) {
  const ruta = join(destino, 'rayfin', '.env');
  const lineas = existsSync(ruta) ? readFileSync(ruta, 'utf8').split(/\r?\n/).filter((l) => l && !/^INT_/.test(l)) : [];
  for (const [k, v] of Object.entries(valores)) if (v) lineas.push(`${k}=${v}`);
  writeFileSync(ruta, `${lineas.join('\n')}\n`);
}

const absoluta = (ruta) => (!ruta ? '' : isAbsolute(ruta) ? ruta : resolve(RAIZ, ruta));

async function desplegarApp(fabric, cfg, token, tenant) {
  const ws = cfg.workspace_id;
  const app = cfg.app;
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
      console.log(`  AVISO: no se puede leer el log del otro ambiente (${e.message}). Monitoreo muestra solo este; `
        + 'volver a correr el instalador cuando el otro ambiente este instalado.');
      otro = ws;
    }
  }
  const logs = {
    [cfg.ambiente]: { ws, endpoint: await endpointLog(ws) },
    [cfg.ambiente === 'PROD' ? 'DEV' : 'PROD']: { ws: otro, endpoint: endpointOtro },
  };
  for (const l of Object.values(logs)) l.endpoint ??= logs[cfg.ambiente].endpoint;

  const destino = prepararCopiaApp();
  const registro = join(destino, 'rayfin', '.deployments.json');
  const urlActual = () => {
    if (!existsSync(registro)) return '';
    const d = JSON.parse(readFileSync(registro, 'utf8')).deployments ?? {};
    return Object.values(d).find((x) => x.fabricWorkspaceId === ws && x.hostingUrl)?.hostingUrl ?? '';
  };
  const m = app.marca ?? {};
  const desplegar = () => {
    escribirEnvApp(destino, {
      INT_ADMIN_EMAILS: app.admins, INT_APP_URL: urlActual(),
      INT_LOG_DEV_WORKSPACE_ID: logs.DEV.ws, INT_LOG_DEV_SQL_ENDPOINT_ID: logs.DEV.endpoint,
      INT_LOG_PROD_WORKSPACE_ID: logs.PROD.ws, INT_LOG_PROD_SQL_ENDPOINT_ID: logs.PROD.endpoint,
      INT_MARCA_NOMBRE: m.nombre, INT_MARCA_LOGO: absoluta(m.logo), INT_MARCA_ICONO: absoluta(m.icono),
      INT_MARCA_COLOR_PRIMARIO: m.color_primario, INT_MARCA_COLOR_ACENTO: m.color_acento,
      INT_MARCA_COLOR_TEXTO: m.color_texto, INT_MARCA_FUENTE: m.fuente,
    });
    ejecutar('node scripts/configurar-instalacion.mjs', destino);
    try {
      ejecutar(`npx rayfin up --workspace-id ${ws} --item-name ${app.nombre_item} --yes`, destino,
        { RAYFIN_TOKEN: token, RAYFIN_TENANT_ID: tenant, RAYFIN_WORKSPACE_ID: ws });
    } catch (e) {
      throw new Error(`${e.message}\n  Si el error es 409 Conflict: Fabric todavia reserva el nombre ${app.nombre_item} de una app `
        + 'borrada hace poco. Esperar o usar otro nombre (app.nombre_item en instalacion.json).');
    }
  };
  const antes = urlActual();
  desplegar();
  // La primera vez la URL de la app recien se conoce despues de desplegar, y el login la necesita.
  if (urlActual() && urlActual() !== antes) {
    console.log('  Redespliegue con la URL de la app (la necesita el login)...');
    desplegar();
  }

  // La app va a su subcarpeta (rayfin up no permite elegirla). Se mueve el item principal (AppBackend): la base de
  // datos, la API GraphQL y las funciones son hijos y se mueven con el.
  const carpeta = await fabric.carpeta(ws, [cfg.carpeta, SUB.app].filter(Boolean).join('/'));
  const items = await fabric.lista(`/workspaces/${ws}/items`);
  const principal = items.find((i) => i.displayName === app.nombre_item && i.type === 'AppBackend');
  if (principal && principal.folderId !== carpeta) {
    await fabric.call('POST', `/workspaces/${ws}/items/${principal.id}/move`, { targetFolderId: carpeta })
      .catch((e) => console.log(`  AVISO: no se pudo mover la app a ${SUB.app}: ${e.message.slice(0, 200)}`));
  }
  const base = items.find((i) => i.displayName === app.nombre_item && i.type === 'SQLDatabase');
  if (!base) throw new Error(`No se encontro la base de datos ${app.nombre_item} de la app`);
  return { url: urlActual(), baseDatosId: base.id };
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

// ---------------------------------------------------------------- Principal

async function main() {
  console.log(`Instalador del integrador v${VERSION}`);
  const cfg = await configuracion();
  const paqueteElegido = Boolean(cfg.paquete);
  cfg.paquete = cfg.paquete || (await paquete());

  titulo('Inicio de sesion');
  // Si hay una sesion de Azure CLI (az login) se usa esa; si no, se abre el navegador.
  const credencial = new ChainedTokenCredential(
    new AzureCliCredential(cfg.tenant_id ? { tenantId: cfg.tenant_id } : {}),
    new InteractiveBrowserCredential({ tenantId: cfg.tenant_id || 'organizations' }),
  );
  const token = async () => (await credencial.getToken('https://api.fabric.microsoft.com/.default')).token;
  const t = await token();
  const claims = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
  console.log(`  ${claims.upn ?? claims.unique_name ?? claims.oid} (tenant ${claims.tid})`);
  const fabric = new Fabric(token);
  const ws = await fabric.call('GET', `/workspaces/${cfg.workspace_id}`);
  console.log(`  Workspace: ${ws.displayName}`);

  titulo('Integrador: plan');
  const pl = await prepararDespliegue(fabric, cfg);
  const plan = await correrDeploy(fabric, cfg, pl, 'plan');
  mostrarPlan(plan);
  if (plan.estado === 'CONFLICTOS') {
    console.error('\nHay conflictos: resolverlos y volver a correr el instalador.');
    process.exit(2);
  }
  if (flag('--plan')) return;
  if (!(await confirmar('\nAplicar el plan?'))) return;

  titulo('Integrador: instalacion');
  // En una reinstalacion ya se conoce la base de la app: el enlace se hace en la misma pasada.
  let enlaceApp = cfg.app_base_datos_id ? { app_workspace_id: cfg.workspace_id, app_base_datos_id: cfg.app_base_datos_id } : {};
  if (cfg.app?.instalar === 'n' && cfg.app_externa?.workspace_id) enlaceApp = await enlaceAppExterna(fabric, cfg.app_externa);
  let r = await correrDeploy(fabric, cfg, pl, 'aplicar', { ...enlaceApp, prueba: enlaceApp.app_base_datos_id && flag('--prueba') ? '1' : '0' });
  console.log('  ', JSON.stringify(r.resultado));

  let app = null;
  if (cfg.app?.instalar === 's' && !flag('--sin-app')) {
    titulo('App');
    app = await desplegarApp(fabric, cfg, await token(), claims.tid);
    if (app.baseDatosId !== cfg.app_base_datos_id) {
      cfg.app_base_datos_id = app.baseDatosId;
      writeFileSync(ARCHIVO, `${JSON.stringify({ ...cfg, paquete: paqueteElegido ? cfg.paquete : undefined }, null, 2)}\n`);
      titulo('Integrador: enlace con la app y prueba');
      r = await correrDeploy(fabric, cfg, pl, 'enlazar', { app_workspace_id: cfg.workspace_id, app_base_datos_id: app.baseDatosId, prueba: '1' });
      console.log('  ', JSON.stringify(r.resultado));
    }
  }

  titulo('Listo');
  console.log(`  Tiempo total: ${duracion(Date.now() - INICIO)}`);
  console.log(`  Integrador v${r.version} instalado en ${ws.displayName}${cfg.carpeta ? ` / ${cfg.carpeta}` : ''} (${cfg.ambiente}).`);
  if (app) {
    console.log(`  App: ${app.url}`);
    console.log(`  Pendiente en la app: pantalla Ambientes -> ${cfg.ambiente} -> Configurar (workspace y service principal).`);
  }
  for (const a of r.avisos ?? []) console.log(`  AVISO: ${a}`);
}

main().catch((e) => {
  console.error(`\nERROR: ${e.message}`);
  process.exit(1);
});
