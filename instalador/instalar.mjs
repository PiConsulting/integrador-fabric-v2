#!/usr/bin/env node
/**
 * Instalador del integrador, version de consola (para automatizar; la forma habitual es el formulario: ui.mjs).
 *
 *   npm run instalar:consola -- <nombre-instalacion> [--plan] [--sin-app] [--si] [--reconfigurar] [--prueba] [--solo-prueba]
 *
 * La prueba de humo (mantenimiento en simulacion) corre siempre en la primera instalacion; en las actualizaciones,
 * solo con --prueba. La configuracion se guarda en <instalaciones>/<nombre>/instalacion.json (ver nucleo.mjs).
 */
import { createInterface } from 'node:readline/promises';

import {
  GUID, NOMBRE_INSTALACION, POR_DEFECTO, VERSION, aplicar, guardarConfig, iniciarSesion, leerConfig, planificar,
  repetirPrueba, validarConfig,
} from './nucleo.mjs';

const args = process.argv.slice(2);
const nombre = args.find((a) => !a.startsWith('--'));
const flag = (f) => args.includes(f);
if (!nombre || !NOMBRE_INSTALACION.test(nombre)) {
  console.error('Uso: npm run instalar:consola -- <nombre-instalacion> [--plan] [--sin-app] [--si] [--reconfigurar] [--prueba] [--solo-prueba]');
  console.error('El nombre identifica la instalacion (minusculas, numeros, - y _), por ejemplo empresa-prod.');
  process.exit(1);
}

const INICIO = Date.now();
let inicioEtapa = INICIO;
const duracion = (ms) => `${Math.floor(ms / 60000)} min ${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')} s`;
const ctxBase = {
  log: (t, tipo) => console.log(tipo === 'detalle' ? `    ${t}` : `  ${t}`),
  aviso: (t) => console.log(`  AVISO: ${t}`),
  etapa: (t) => {
    const ahora = Date.now();
    if (inicioEtapa !== INICIO) console.log(`  (${duracion(ahora - inicioEtapa)})`);
    inicioEtapa = ahora;
    console.log(`\n=== ${t} ===`);
  },
};

const PREGUNTAS = [
  ['workspace_id', 'Id del workspace donde se instala (GUID, se ve en la URL de Fabric)'],
  ['carpeta', 'Carpeta del workspace para los items nuevos (vacio = raiz)'],
  ['ambiente', 'Ambiente (PROD, DEV o DEV_PROD = los dos en una pasada)'],
  ['workspace_id_dev', 'Id del workspace de desarrollo (el de arriba es el de produccion y lleva la app)'],
  ['lh_bronze', 'Lakehouse Bronze (si existe se usa; si no, se crea)'],
  ['lh_silver', 'Lakehouse Silver'],
  ['lh_control', 'Lakehouse de control del integrador'],
  ['schema_staging', 'Esquema de staging en Bronze'],
  ['conexion_pipelines', 'Conexion FabricDataPipelines (existente; se recomienda autenticada con el SP)'],
  ['conexion_notebook', 'Conexion Notebook (existente; se recomienda autenticada con el SP)'],
  ['sp_kv_url', 'Key Vault con los secretos del service principal (https://<kv>.vault.azure.net/)'],
  ['sp_secreto_client_id', 'Nombre del secreto con el client id del SP'],
  ['sp_secreto_client_secret', 'Nombre del secreto con el client secret del SP'],
  ['sp_secreto_tenant', 'Nombre del secreto con el tenant (vacio = el del workspace)'],
  ['hora_mantenimiento', 'Hora del mantenimiento diario (HH:mm, vacio = no programar)'],
  ['zona_horaria', 'Zona horaria (IANA)'],
  ['zona_horaria_fabric', 'La misma zona, con el nombre de Windows'],
  ['app.instalar', 'Instalar la app (s/n)'],
  ['app_externa.workspace_id', 'Workspace donde esta instalada la app de la empresa (vacio = sin app por ahora)'],
  ['app_externa.nombre_item', 'Nombre del item de esa app'],
  ['app.nombre_item', 'Nombre del item de la app'],
  ['app.admins', 'Emails de los administradores de la app (separados por coma)'],
  ['app.workspace_otro_ambiente', 'Workspace del otro ambiente, para ver su log en Monitoreo (vacio = solo este)'],
  ['app.marca.nombre', 'Marca: nombre (vacio = Integrador)'],
  ['app.marca.logo', 'Marca: ruta al logo (png/svg; vacio = sin logo)'],
  ['app.marca.icono', 'Marca: ruta al icono de la pestana (vacio = generico)'],
  ['app.marca.color_primario', 'Marca: color primario #rrggbb (vacio = azul)'],
  ['app.marca.color_acento', 'Marca: color de acento #rrggbb'],
  ['app.marca.color_texto', 'Marca: color de texto #rrggbb'],
  ['app.marca.fuente', 'Marca: fuente de Google Fonts (vacio = la del sistema)'],
];

const leer = (obj, clave) => clave.split('.').reduce((o, k) => o?.[k], obj);
function escribir(obj, clave, valor) {
  const partes = clave.split('.');
  let o = obj;
  for (const p of partes.slice(0, -1)) o = o[p] ??= {};
  o[partes.at(-1)] = valor;
}

async function configuracion() {
  const previa = leerConfig(nombre);
  if (previa && !flag('--reconfigurar')) return previa;
  const cfg = structuredClone(previa ?? POR_DEFECTO);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`Configuracion de la instalacion "${nombre}" (Enter = valor entre corchetes).`);
  for (;;) {
    for (const [clave, texto] of PREGUNTAS) {
      const doble = leer(cfg, 'ambiente') === 'DEV_PROD';
      if (doble) escribir(cfg, 'app.instalar', 's');
      const conApp = leer(cfg, 'app.instalar') !== 'n';
      if (clave === 'workspace_id_dev' && !doble) continue;
      if (doble && ['app.instalar', 'app.workspace_otro_ambiente'].includes(clave)) continue;
      if (clave.startsWith('app.') && clave !== 'app.instalar' && !conApp) continue;
      if (clave.startsWith('app_externa.') && conApp) continue;
      if (clave === 'app_externa.nombre_item' && !leer(cfg, 'app_externa.workspace_id')) continue;
      const actual = leer(cfg, clave) ?? '';
      escribir(cfg, clave, ((await rl.question(`  ${texto} [${actual}]: `)).trim() || actual).trim());
    }
    const errores = validarConfig(cfg);
    if (!Object.keys(errores).length) break;
    for (const [k, m] of Object.entries(errores)) console.log(`    ${k}: ${m}`);
    console.log('  Corregir los valores marcados.');
  }
  rl.close();
  guardarConfig(nombre, cfg);
  return cfg;
}

async function confirmar(pregunta) {
  if (flag('--si')) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const r = (await rl.question(`${pregunta} (s/n): `)).trim().toLowerCase();
  rl.close();
  return r === 's';
}

async function main() {
  console.log(`Instalador del integrador v${VERSION}`);
  const cfg = await configuracion();
  if (!GUID.test(cfg.workspace_id ?? '')) throw new Error('Falta el workspace: correr con --reconfigurar');

  ctxBase.etapa('Inicio de sesion');
  const sesion = await iniciarSesion({ tenant: cfg.tenant_id });
  console.log(`  ${sesion.usuario} (tenant ${sesion.tenant})`);
  const ctx = { ...ctxBase, nombre, cfg, sesion };

  const { plId, plan } = await planificar(ctx);
  for (const p of plan.plan ?? []) {
    console.log(`  ${(p.ambiente ? `[${p.ambiente}] ` : '') + p.accion.padEnd(28)} ${p.tipo.padEnd(16)} ${p.objeto.padEnd(28)} ${p.detalle ?? ''}`);
  }
  for (const a of plan.avisos ?? []) console.log(`  AVISO: ${a}`);
  if (plan.estado === 'CONFLICTOS') {
    console.error('\nHay conflictos: resolverlos y volver a correr el instalador.');
    process.exit(2);
  }
  if (flag('--plan')) return;
  if (!(await confirmar('\nInstalar segun la revision?'))) return;

  const r = await aplicar(ctx, plId, { sinApp: flag('--sin-app'), prueba: flag('--prueba') || undefined });
  ctx.etapa('Listo');
  console.log(`  Tiempo total: ${duracion(Date.now() - INICIO)}`);
  console.log(`  Integrador v${r.version} instalado (${r.ambiente}${r.carpeta ? `, carpeta ${r.carpeta}` : ''}).`);
  if (r.app) {
    console.log(`  App: ${r.app}`);
    console.log(r.ambientes?.length
      ? `  Ambientes cargados en la app: ${r.ambientes.join(', ')} (en la app, Ambientes -> Verificar).`
      : `  Pendiente en la app: pantalla Ambientes -> ${r.ambiente} -> Configurar (workspace y service principal).`);
  }
  mostrarPruebas(r.pruebas);
}

/** Resultado de la prueba de humo; si fallo, sale con codigo 3 (instalado, pero la prueba no paso). */
function mostrarPruebas(pruebas = []) {
  for (const p of pruebas) console.log(`  Prueba de humo ${p.ambiente ?? ''}: ${p.ok ? 'OK' : `FALLO - ${p.error}`}`);
  if (pruebas.some((p) => !p.ok)) {
    console.error(`\nLa prueba de humo fallo. Corregir la causa y repetirla con: npm run instalar:consola -- ${nombre} --solo-prueba`);
    process.exitCode = 3;
  }
}

/** --solo-prueba: repite el mantenimiento en simulacion en los workspaces de la instalacion, sin reinstalar. */
async function soloPrueba() {
  const cfg = leerConfig(nombre);
  if (!cfg) throw new Error(`No existe la instalacion ${nombre}`);
  ctxBase.etapa('Inicio de sesion');
  const sesion = await iniciarSesion({ tenant: cfg.tenant_id });
  console.log(`  ${sesion.usuario} (tenant ${sesion.tenant})`);
  mostrarPruebas(await repetirPrueba({ ...ctxBase, nombre, cfg, sesion }));
}

(flag('--solo-prueba') ? soloPrueba() : main()).catch((e) => {
  console.error(`\nERROR: ${e.message}`);
  process.exit(1);
});
