import {
  AudienceType,
  UserDataFunctions,
  UserThrownError,
  type RayfinContext,
} from '@microsoft/fabric-user-data-functions';

import type { AppSchema } from '../../data/schema.js';
import { ADMIN_EMAILS_FUNCIONES } from './admins.js';
import { camelToSnake } from './nombres.js';
import { horasProgramadas, leerProgramacion } from './programacion.js';

const udf = new UserDataFunctions();

/**
 * Nombres fijos de los items del integrador (los crea el instalador en cada workspace). El workspace de cada ambiente
 * se configura en la entidad `Ambiente`; los ids se buscan por nombre en cada llamada.
 */
const PIPELINE_ORQUESTADOR = 'pl_int_orquestador';
const PIPELINE_IDENTIDAD = 'pl_int_identidad';
const LAKEHOUSE_BRONZE = 'lh_bronze';
const LAKEHOUSE_SILVER = 'lh_silver';
const PREFIJO_ENTORNO = 'env_int_';
const TAMANOS_NODO: Record<string, { vCores: number; memoria: string }> = {
  Small: { vCores: 4, memoria: '32 GB' },
  Medium: { vCores: 8, memoria: '64 GB' },
  Large: { vCores: 16, memoria: '128 GB' },
  XLarge: { vCores: 32, memoria: '256 GB' },
  XXLarge: { vCores: 64, memoria: '512 GB' },
};
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Workspace configurado para el ambiente (entidad `Ambiente`). */
async function workspaceDe<A extends AudienceType>(ctx: RayfinContext<AppSchema, A>, ambiente: string): Promise<string> {
  const fila = await ctx
    .getDataClient()
    .Ambiente.select(['workspace_id'])
    .where({ ambiente: { eq: ambiente } })
    .findFirst();
  const ws = String(fila?.workspace_id ?? '');
  if (!GUID.test(ws)) {
    throw new UserThrownError(`El ambiente ${ambiente} no está configurado. Cargá su workspace en «Ambientes».`);
  }
  return ws;
}

/** Pipelines del integrador del ambiente: workspace, orquestador y `pl_int_identidad`, buscados por nombre. */
async function destinoDe(
  ctx: RayfinContext<AppSchema, AudienceType.Fabric>,
  ambiente: string,
): Promise<{ workspaceId: string; pipelineId: string; identidadPipelineId: string }> {
  const workspaceId = await workspaceDe(ctx, ambiente);
  const r = await fetch(`https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/dataPipelines`, {
    headers: { Authorization: `Bearer ${ctx.Tokens.Fabric}` },
  });
  if (!r.ok) {
    throw new UserThrownError(`No se pudieron leer los pipelines del workspace de ${ambiente} (${r.status}).`);
  }
  const pipelines = ((await r.json()) as { value?: { id: string; displayName: string }[] }).value ?? [];
  const id = (nombre: string) => {
    const p = pipelines.find((x) => x.displayName === nombre);
    if (!p) throw new UserThrownError(`No existe ${nombre} en el workspace de ${ambiente}. ¿Está instalado el integrador?`);
    return p.id;
  };
  return { workspaceId, pipelineId: id(PIPELINE_ORQUESTADOR), identidadPipelineId: id(PIPELINE_IDENTIDAD) };
}

/** Un perfil de cómputo con la configuración publicada de su environment. */
interface PerfilDisponible {
  perfil: string;
  environment: string;
  pool: string | null;
  tamanoNodo: string | null;
  vCoresNodo: number | null;
  memoriaNodo: string | null;
  coresExecutor: number | null;
  memoriaExecutor: string | null;
  maxExecutors: number | null;
  publicado: boolean;
}

/**
 * Lanza `pl_int_orquestador` para una sola tabla.
 * DEV: el dueño de la tabla o un administrador. PROD: solo administradores y con la tabla habilitada.
 */
udf.func(
  'lanzarCarga',
  async (
    tablaId: string,
    ambiente: string,
    ctx: RayfinContext<AppSchema, AudienceType.Fabric>,
  ): Promise<{ jobInstanceId: string; ambiente: string }> => {
    const email = (ctx.getClaims().email ?? '').toLowerCase();
    const esAdmin = ADMIN_EMAILS_FUNCIONES.includes(email);
    const data = ctx.getDataClient();

    const tabla = await data.TablaIngesta.select(['id', 'owner_id', 'activo_dev'])
      .where({ id: { eq: tablaId } })
      .findFirst();
    if (!tabla) {
      throw new UserThrownError('La tabla no existe.');
    }

    if (ambiente === 'DEV') {
      if (!esAdmin && tabla.owner_id !== ctx.user.id) {
        throw new UserThrownError('Solo el dueño de la tabla o un administrador pueden lanzar la carga en DEV.');
      }
      if (String(tabla.activo_dev) !== 'true') {
        throw new UserThrownError('La tabla está pausada en DEV.');
      }
    } else {
      if (!esAdmin) {
        throw new UserThrownError('Solo un administrador puede lanzar cargas en PROD.');
      }
      const hab = await data.HabilitacionProd.select(['id', 'activo'])
        .where({ tabla_id: { eq: tablaId } })
        .findFirst();
      if (!hab || String(hab.activo) !== 'true') {
        throw new UserThrownError('La tabla no está habilitada en PROD.');
      }
    }

    const destino = await destinoDe(ctx, ambiente);
    const url = `https://api.fabric.microsoft.com/v1/workspaces/${destino.workspaceId}/items/${destino.pipelineId}/jobs/instances?jobType=Pipeline`;
    const respuesta = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.Tokens.Fabric}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ executionData: { parameters: { id_tablas: tablaId } } }),
    });
    if (respuesta.status !== 202) {
      const detalle = (await respuesta.text()).slice(0, 300);
      throw new UserThrownError(`Fabric rechazó la ejecución (${respuesta.status}): ${detalle}`);
    }
    const location = respuesta.headers.get('Location') ?? '';
    const jobInstanceId = location.replace(/\/$/, '').split('/').pop() ?? '';
    console.log(`lanzarCarga ${ambiente} tabla=${tablaId} job=${jobInstanceId}`);
    return { jobInstanceId, ambiente };
  },
  [],
);

/** Estado de una ejecución de `pl_int_orquestador` lanzada con `lanzarCarga`. Lo puede consultar cualquier usuario. */
udf.func(
  'estadoCarga',
  async (
    jobInstanceId: string,
    ambiente: string,
    ctx: RayfinContext<AppSchema, AudienceType.Fabric>,
  ): Promise<{ estado: string; fin?: string; error?: string }> => {
    if (!GUID.test(jobInstanceId)) {
      throw new UserThrownError('El identificador de la ejecución no es válido.');
    }
    const destino = await destinoDe(ctx, ambiente);
    const url =
      `https://api.fabric.microsoft.com/v1/workspaces/${destino.workspaceId}` +
      `/items/${destino.pipelineId}/jobs/instances/${jobInstanceId}`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${ctx.Tokens.Fabric}` } });
    if (!r.ok) {
      const detalle = (await r.text()).slice(0, 300);
      throw new UserThrownError(`No se pudo leer el estado de la ejecución (${r.status}): ${detalle}`);
    }
    const job = (await r.json()) as { status?: string; endTimeUtc?: string | null; failureReason?: { message?: string } | null };
    return {
      estado: job.status ?? 'Unknown',
      fin: job.endTimeUtc ?? undefined,
      error: job.failureReason?.message ?? undefined,
    };
  },
  [],
);

/**
 * Id de cada lakehouse del workspace, por nombre. OneLake no acepta mezclar el id del workspace con el nombre del
 * lakehouse (y hay tenants con los nombres deshabilitados: «FriendlyNameSupportDisabled»), así que se usan ids.
 */
async function idsDeLakehouses(token: string, workspaceId: string): Promise<Map<string, string>> {
  const r = await fetch(`https://api.fabric.microsoft.com/v1/workspaces/${workspaceId}/lakehouses`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) {
    throw new UserThrownError(`No se pudieron leer los lakehouses del workspace de DEV (${r.status}).`);
  }
  const lista = ((await r.json()) as { value?: { id: string; displayName: string }[] }).value ?? [];
  return new Map(lista.map((l) => [l.displayName.toLowerCase(), l.id]));
}

/** Borra un directorio de OneLake (recursivo), con ids de workspace y lakehouse. Devuelve false si no existía. */
async function borrarDeOneLake(token: string, workspaceId: string, lakehouseId: string, ruta: string): Promise<boolean> {
  const base = `https://onelake.dfs.fabric.microsoft.com/${workspaceId}/${lakehouseId}/${ruta}?recursive=true`;
  let continuacion: string | null = null;
  do {
    const url: string = continuacion ? `${base}&continuation=${encodeURIComponent(continuacion)}` : base;
    const r = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, 'x-ms-version': '2021-08-06' },
    });
    if (r.status === 404) return false;
    if (!r.ok) {
      const detalle = (await r.text()).slice(0, 300);
      throw new UserThrownError(`No se pudo borrar ${ruta} (${r.status}): ${detalle}`);
    }
    continuacion = r.headers.get('x-ms-continuation');
  } while (continuacion);
  return true;
}

/**
 * Da de baja una tabla: borra su configuración (horarios, habilitación de PROD, extensión del origen y la tabla)
 * y, si se pide, sus tablas de Bronze, staging y Silver en OneLake. Solo administradores y con la tabla fuera de PROD.
 * El historial del log no se toca.
 */
/**
 * Un error inesperado (de la base, de OneLake, de la red) llega a la app como «InternalError» sin detalle.
 * Se reenvía con su texto real para que se pueda saber qué pasó.
 */
function paraUsuario(e: unknown, contexto: string): Error {
  if (e instanceof UserThrownError) return e;
  const detalle = e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e);
  console.error(`${contexto}: ${detalle}`);
  return new UserThrownError(`${contexto}. Detalle: ${detalle.slice(0, 500)}`);
}

udf.func(
  'darDeBajaTabla',
  async (
    tablaId: string,
    borrarDatos: boolean,
    ctx: RayfinContext<AppSchema, AudienceType.Storage | AudienceType.Fabric>,
  ): Promise<{ filasBorradas: string[]; tablasBorradas: string[]; tablasInexistentes: string[] }> => {
    try {
      return await bajaDeTabla(tablaId, borrarDatos, ctx);
    } catch (e) {
      throw paraUsuario(e, 'No se pudo dar de baja la tabla');
    }
  },
  [],
);

async function bajaDeTabla(
  tablaId: string,
  borrarDatos: boolean,
  ctx: RayfinContext<AppSchema, AudienceType.Storage | AudienceType.Fabric>,
): Promise<{ filasBorradas: string[]; tablasBorradas: string[]; tablasInexistentes: string[] }> {
  {
    const email = (ctx.getClaims().email ?? '').toLowerCase();
    if (!ADMIN_EMAILS_FUNCIONES.includes(email)) {
      throw new UserThrownError('Solo un administrador puede dar de baja una tabla.');
    }
    const data = ctx.getDataClient();
    const tabla = await data.TablaIngesta.select(['id', 'nombre', 'origen', 'nombre_destino'])
      .where({ id: { eq: tablaId } })
      .findFirst();
    if (!tabla) {
      throw new UserThrownError('La tabla no existe.');
    }
    // Los ids de las tablas hijas se guardan en minúsculas; se buscan con las dos variantes por las dudas.
    const ids = [...new Set([tablaId, tablaId.toLowerCase(), String(tabla.id), String(tabla.id).toLowerCase()])];
    const habs = await data.HabilitacionProd.select(['id', 'activo']).where({ tabla_id: { in: ids } }).execute();
    if (habs.some((h) => String(h.activo) === 'true')) {
      throw new UserThrownError('La tabla está habilitada en PROD. Quitala de PROD antes de darla de baja.');
    }

    const tablasBorradas: string[] = [];
    const tablasInexistentes: string[] = [];
    if (borrarDatos) {
      const origen = camelToSnake(String(tabla.origen ?? ''));
      const nombre = camelToSnake(String(tabla.nombre));
      const silver = tabla.nombre_destino ? camelToSnake(String(tabla.nombre_destino)) : nombre;
      // La baja solo se permite fuera de PROD: los datos que se borran son los de DEV.
      const workspaceId = await workspaceDe(ctx, 'DEV');
      const lakehouses = await idsDeLakehouses(ctx.Tokens.Fabric, workspaceId);
      const idDe = (nombre: string) => {
        const id = lakehouses.get(nombre.toLowerCase());
        if (!id) throw new UserThrownError(`No existe el lakehouse ${nombre} en el workspace de DEV.`);
        return id;
      };
      const rutas = [
        { lh: LAKEHOUSE_BRONZE, ruta: `Tables/${origen}/${nombre}` },
        { lh: LAKEHOUSE_BRONZE, ruta: `Tables/stg/${origen}_${nombre}` },
        { lh: LAKEHOUSE_SILVER, ruta: `Tables/${origen}/${silver}` },
      ];
      for (const r of rutas) {
        const borrada = await borrarDeOneLake(ctx.Tokens.Storage, workspaceId, idDe(r.lh), r.ruta);
        (borrada ? tablasBorradas : tablasInexistentes).push(`${r.lh}/${r.ruta}`);
      }
    }

    const filasBorradas: string[] = [];
    const [horarios, origenesBd, origenesArchivo] = await Promise.all([
      data.Horario.select(['id']).where({ tabla_id: { in: ids } }).execute(),
      data.OrigenBaseDatos.select(['id']).where({ tabla_id: { in: ids } }).execute(),
      data.OrigenArchivo.select(['id']).where({ tabla_id: { in: ids } }).execute(),
    ]);
    for (const h of horarios) await data.Horario.delete({ id: String(h.id) });
    if (horarios.length) filasBorradas.push(`${horarios.length} horario(s)`);
    for (const h of habs) await data.HabilitacionProd.delete({ id: String(h.id) });
    if (habs.length) filasBorradas.push('habilitación de PROD');
    for (const o of origenesBd) await data.OrigenBaseDatos.delete({ id: String(o.id) });
    for (const o of origenesArchivo) await data.OrigenArchivo.delete({ id: String(o.id) });
    if (origenesBd.length + origenesArchivo.length) filasBorradas.push('origen');
    await data.TablaIngesta.delete({ id: String(tabla.id) });
    filasBorradas.push('tabla');

    console.log(`darDeBajaTabla tabla=${tablaId} por=${email} borradas=${tablasBorradas.join(',')}`);
    return { filasBorradas, tablasBorradas, tablasInexistentes };
  }
}

function exigirAdmin(ctx: RayfinContext<AppSchema, AudienceType.Fabric>): void {
  const email = (ctx.getClaims().email ?? '').toLowerCase();
  if (!ADMIN_EMAILS_FUNCIONES.includes(email)) {
    throw new UserThrownError('Solo un administrador puede modificar la programación de PROD.');
  }
}

type ModoIdentidad = 'verificar' | 'aplicar' | 'programar';

/** Lee la identidad de ejecución (service principal) configurada para el ambiente. */
async function identidadDe(ctx: RayfinContext<AppSchema, AudienceType.Fabric>, ambiente: string) {
  const ident = await ctx
    .getDataClient()
    .Ambiente.select(['id', 'kv_url', 'secreto_client_id', 'secreto_client_secret', 'secreto_tenant', 'ultimo_job_id', 'ultimo_estado'])
    .where({ ambiente: { eq: ambiente } })
    .findFirst();
  if (!ident || !ident.kv_url || !ident.secreto_client_id || !ident.secreto_client_secret) {
    throw new UserThrownError(`No hay service principal configurado para ${ambiente}. Configuralo en «Ambientes».`);
  }
  return ident;
}

/**
 * Lanza `pl_int_identidad`. El pipeline corre como su último publicador y su notebook con la identidad del workspace,
 * que lee de Key Vault los secretos del service principal y opera como él. Devuelve el id de la ejecución.
 */
async function lanzarIdentidad(
  token: string,
  destino: { workspaceId: string; identidadPipelineId: string },
  ident: { kv_url?: unknown; secreto_client_id?: unknown; secreto_client_secret?: unknown; secreto_tenant?: unknown },
  modo: ModoIdentidad,
  extra: Record<string, string> = {},
): Promise<string> {
  const url = `https://api.fabric.microsoft.com/v1/workspaces/${destino.workspaceId}/items/${destino.identidadPipelineId}/jobs/instances?jobType=Pipeline`;
  const parameters = {
    modo,
    kv_url: String(ident.kv_url ?? ''),
    secreto_client_id: String(ident.secreto_client_id ?? ''),
    secreto_client_secret: String(ident.secreto_client_secret ?? ''),
    secreto_tenant: String(ident.secreto_tenant ?? ''),
    ...extra,
  };
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ executionData: { parameters } }),
  });
  if (r.status !== 202) {
    const detalle = (await r.text()).slice(0, 300);
    throw new UserThrownError(`Fabric rechazó la ejecución de pl_int_identidad (${r.status}): ${detalle}`);
  }
  return (r.headers.get('Location') ?? '').replace(/\/$/, '').split('/').pop() ?? '';
}

/** El error de la notebook viene embebido en el mensaje del pipeline; se extrae para mostrarlo. */
function errorDeNotebook(mensaje: string): string {
  const m = mensaje.match(/"errorValue":"(.*?)","message"/);
  return (m ? m[1] : mensaje).slice(0, 2000);
}

/**
 * Verifica o aplica el service principal de ejecución del ambiente (solo administradores).
 * - verificar: comprueba el secreto, los permisos (workspace y conexiones) y los dueños de las programaciones.
 * - aplicar: además republica los pipelines `pl_int_*` y deja sus programaciones a nombre del SP.
 */
udf.func(
  'ejecutarIdentidad',
  async (
    ambiente: string,
    modo: string,
    ctx: RayfinContext<AppSchema, AudienceType.Fabric>,
  ): Promise<{ jobInstanceId: string }> => {
    const email = (ctx.getClaims().email ?? '').toLowerCase();
    if (!ADMIN_EMAILS_FUNCIONES.includes(email)) {
      throw new UserThrownError('Solo un administrador puede verificar o aplicar la identidad de ejecución.');
    }
    if (modo !== 'verificar' && modo !== 'aplicar') {
      throw new UserThrownError('Modo inválido.');
    }
    const ident = await identidadDe(ctx, ambiente);
    if (ident.ultimo_estado === 'EN_CURSO') {
      throw new UserThrownError('Ya hay una verificación o aplicación en curso. Esperá a que termine.');
    }
    const destino = await destinoDe(ctx, ambiente);
    const jobInstanceId = await lanzarIdentidad(ctx.Tokens.Fabric, destino, ident, modo);
    await ctx.getDataClient().Ambiente.update(
      { id: String(ident.id) },
      {
        ultima_accion: modo,
        ultimo_job_id: jobInstanceId,
        ultimo_estado: 'EN_CURSO',
        ultimo_resultado: '',
        ultima_accion_por: email,
        ultima_accion_en: new Date(),
      },
    );
    console.log(`ejecutarIdentidad ${ambiente} modo=${modo} job=${jobInstanceId} por=${email}`);
    return { jobInstanceId };
  },
  [],
);

/**
 * Estado de la última verificación o aplicación del ambiente. Si terminó, guarda el resultado en `Ambiente`.
 */
udf.func(
  'estadoIdentidad',
  async (
    ambiente: string,
    ctx: RayfinContext<AppSchema, AudienceType.Fabric>,
  ): Promise<{ estado: string; resultado: string }> => {
    const ident = await identidadDe(ctx, ambiente);
    const jobId = String(ident.ultimo_job_id ?? '');
    if (ident.ultimo_estado !== 'EN_CURSO' || !GUID.test(jobId)) {
      return { estado: String(ident.ultimo_estado ?? ''), resultado: '' };
    }
    const destino = await destinoDe(ctx, ambiente);
    const base = `https://api.fabric.microsoft.com/v1/workspaces/${destino.workspaceId}`;
    const auth = { Authorization: `Bearer ${ctx.Tokens.Fabric}`, 'Content-Type': 'application/json' };
    const r = await fetch(`${base}/items/${destino.identidadPipelineId}/jobs/instances/${jobId}`, { headers: auth });
    if (!r.ok) {
      throw new UserThrownError(`No se pudo leer el estado de la ejecución (${r.status}).`);
    }
    const job = (await r.json()) as { status?: string; failureReason?: { message?: string } | null };
    if (job.status === 'NotStarted' || job.status === 'InProgress') {
      return { estado: 'EN_CURSO', resultado: '' };
    }
    let estado = 'ERROR';
    let resultado = errorDeNotebook(job.failureReason?.message ?? `La ejecución terminó con estado ${job.status}.`);
    let spObjectId: string | undefined;
    if (job.status === 'Completed') {
      const hoy = Date.now();
      const q = await fetch(`${base}/datapipelines/pipelineruns/${jobId}/queryactivityruns`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          filters: [],
          lastUpdatedAfter: new Date(hoy - 2 * 86_400_000).toISOString(),
          lastUpdatedBefore: new Date(hoy + 86_400_000).toISOString(),
        }),
      });
      const actividades = q.ok
        ? (((await q.json()) as { value?: { output?: { result?: { exitValue?: string } } }[] }).value ?? [])
        : [];
      const salida = actividades.map((a) => a.output?.result?.exitValue).find((v) => !!v);
      estado = 'OK';
      resultado = (salida ?? '{}').slice(0, 4000);
      try {
        spObjectId = (JSON.parse(resultado) as { service_principal?: { object_id?: string } }).service_principal?.object_id;
      } catch {
        // El resumen se guarda igual aunque no se pueda leer el object id.
      }
    }
    await ctx.getDataClient().Ambiente.update(
      { id: String(ident.id) },
      { ultimo_estado: estado, ultimo_resultado: resultado, ...(spObjectId ? { sp_object_id: spObjectId } : {}) },
    );
    return { estado, resultado };
  },
  [],
);

/**
 * Recalcula la programación del orquestador de PROD con los horarios PROD activos de tablas habilitadas.
 * Se llama al agregar o quitar un horario y al habilitar o deshabilitar una tabla en PROD.
 * La programación queda a nombre del service principal de PROD (una programación corre con su dueño): la aplica
 * `pl_int_identidad` en modo programar, en segundo plano.
 */
udf.func(
  'sincronizarProgramacion',
  async (ctx: RayfinContext<AppSchema, AudienceType.Fabric>): Promise<{ horas: string[]; jobInstanceId: string }> => {
    exigirAdmin(ctx);
    const data = ctx.getDataClient();
    const [horarios, habilitaciones, ident, destino] = await Promise.all([
      data.Horario.select(['tabla_id', 'ambiente', 'hora_minuto', 'activo']).execute(),
      data.HabilitacionProd.select(['tabla_id', 'activo']).execute(),
      identidadDe(ctx, 'PROD'),
      destinoDe(ctx, 'PROD'),
    ]);
    const horas = horasProgramadas(
      horarios as unknown as Parameters<typeof horasProgramadas>[0],
      habilitaciones as unknown as Parameters<typeof horasProgramadas>[1],
    );
    const jobInstanceId = await lanzarIdentidad(ctx.Tokens.Fabric, destino, ident, 'programar', {
      pipeline_programar: destino.pipelineId,
      horas: JSON.stringify(horas),
    });
    console.log(`sincronizarProgramacion horas=${horas.join(',')} job=${jobInstanceId}`);
    return { horas, jobInstanceId };
  },
  [],
);

/** Horas en que hoy está programado el orquestador de PROD (lo que efectivamente tiene Fabric). */
udf.func(
  'obtenerProgramacion',
  async (ctx: RayfinContext<AppSchema, AudienceType.Fabric>): Promise<{ horas: string[]; activa: boolean }> => {
    exigirAdmin(ctx);
    const destino = await destinoDe(ctx, 'PROD');
    const progs = await leerProgramacion(ctx.Tokens.Fabric, destino.workspaceId, destino.pipelineId);
    const horas = [...new Set(progs.filter((p) => p.enabled).flatMap((p) => p.configuration?.times ?? []))].sort();
    return { horas, activa: horas.length > 0 };
  },
  [],
);

/**
 * Perfiles de cómputo disponibles: los environments env_int_<perfil> del workspace, con la configuración
 * publicada (que es la que usan las corridas) y el tamaño de nodo de su pool.
 */
udf.func(
  'listarPerfiles',
  async (ctx: RayfinContext<AppSchema, AudienceType.Fabric>): Promise<PerfilDisponible[]> => {
    const base = `https://api.fabric.microsoft.com/v1/workspaces/${await workspaceDe(ctx, 'DEV')}`;
    const leer = async <T>(url: string): Promise<{ ok: boolean; status: number; body: T | null }> => {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${ctx.Tokens.Fabric}` } });
      return { ok: r.ok, status: r.status, body: r.ok ? ((await r.json()) as T) : null };
    };
    const [envs, pools] = await Promise.all([
      leer<{ value?: { id: string; displayName: string }[] }>(`${base}/environments`),
      leer<{ value?: { name: string; nodeSize?: string }[] }>(`${base}/spark/pools`),
    ]);
    if (!envs.ok) {
      throw new UserThrownError(`No se pudieron leer los environments (${envs.status}).`);
    }
    const tamanoPool = new Map((pools.body?.value ?? []).map((p) => [p.name, p.nodeSize ?? null]));
    const entornos = (envs.body?.value ?? []).filter((e) => e.displayName.startsWith(PREFIJO_ENTORNO));
    const perfiles = await Promise.all(
      entornos.map(async (e): Promise<PerfilDisponible> => {
        const c = await leer<{
          instancePool?: { name?: string };
          executorCores?: number;
          executorMemory?: string;
          dynamicExecutorAllocation?: { enabled?: boolean; maxExecutors?: number };
        }>(`${base}/environments/${e.id}/sparkcompute`);
        const pool = c.body?.instancePool?.name ?? null;
        const tamano = pool ? (tamanoPool.get(pool) ?? null) : null;
        return {
          perfil: e.displayName.slice(PREFIJO_ENTORNO.length),
          environment: e.displayName,
          pool,
          tamanoNodo: tamano,
          vCoresNodo: tamano ? (TAMANOS_NODO[tamano]?.vCores ?? null) : null,
          memoriaNodo: tamano ? (TAMANOS_NODO[tamano]?.memoria ?? null) : null,
          coresExecutor: c.body?.executorCores ?? null,
          memoriaExecutor: c.body?.executorMemory ?? null,
          maxExecutors: c.body?.dynamicExecutorAllocation?.maxExecutors ?? null,
          publicado: c.ok,
        };
      }),
    );
    const orden = ['small', 'medium', 'large'];
    return perfiles.sort((a, b) => orden.indexOf(a.perfil) - orden.indexOf(b.perfil));
  },
  [],
);
