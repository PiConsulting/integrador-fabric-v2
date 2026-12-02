import { TIPOS_ORIGEN_KEY_VAULT, type Ambiente, type FormatoArchivo, type TipoCarga, type TipoOrigen } from '../../rayfin/data/dominios';
import { camelToSnake, claveTabla, esArchivo, esBaseDatos, type DatosTabla } from '@/lib/reglas';

import { getRayfinClient } from './rayfinClient';

const comoBool = (v: unknown): boolean => v === true || v === 'true';
const comoFecha = (v: unknown): Date | null => (v ? new Date(v as string) : null);

function usuarioActual(): { id: string; email: string } {
  const session = getRayfinClient().auth.getSession();
  if (!session.isAuthenticated || !session.user) {
    throw new Error('La sesión no está iniciada.');
  }
  return { id: session.user.id, email: (session.user.email ?? '').toLowerCase() };
}

// ---------------------------------------------------------------- Conexiones

export interface Conexion {
  id: string;
  nombre_conexion: string;
  ambiente: Ambiente;
  id_conexion_fabric?: string;
  tipo_origen: TipoOrigen;
  kv_url?: string;
  secreto_client_id?: string;
  secreto_client_secret?: string;
  secreto_tenant?: string;
  descripcion?: string;
  activo: boolean;
  modificado_por: string;
  modificado_en: Date | null;
}

const CAMPOS_CONEXION = [
  'id', 'nombre_conexion', 'ambiente', 'id_conexion_fabric', 'tipo_origen', 'kv_url', 'secreto_client_id',
  'secreto_client_secret', 'secreto_tenant', 'descripcion', 'activo', 'modificado_por', 'modificado_en',
] as const;

export async function listarConexiones(): Promise<Conexion[]> {
  const filas = await getRayfinClient()
    .data.Conexion.select([...CAMPOS_CONEXION])
    .orderBy({ nombre_conexion: 'asc' })
    .execute();
  return filas.map((f) => ({ ...f, activo: comoBool(f.activo), modificado_en: comoFecha(f.modificado_en) }) as Conexion);
}

export interface DatosConexion {
  nombre_conexion: string;
  ambiente: Ambiente;
  id_conexion_fabric: string;
  tipo_origen: TipoOrigen;
  kv_url?: string;
  secreto_client_id?: string;
  secreto_client_secret?: string;
  secreto_tenant?: string;
  descripcion?: string;
  activo: boolean;
}

export async function guardarConexion(datos: DatosConexion, id?: string): Promise<void> {
  const u = usuarioActual();
  const ahora = new Date();
  const kv = TIPOS_ORIGEN_KEY_VAULT.includes(datos.tipo_origen);
  const texto = (s?: string) => s?.trim() || undefined;
  const fila = {
    ...datos,
    nombre_conexion: datos.nombre_conexion.trim(),
    // Los orígenes leídos con notebook no usan conexión de Fabric: guardan dónde están los secretos.
    id_conexion_fabric: kv ? undefined : datos.id_conexion_fabric.trim().toLowerCase(),
    kv_url: kv ? texto(datos.kv_url) : undefined,
    secreto_client_id: kv ? texto(datos.secreto_client_id) : undefined,
    secreto_client_secret: kv ? texto(datos.secreto_client_secret) : undefined,
    secreto_tenant: kv ? texto(datos.secreto_tenant) : undefined,
    descripcion: texto(datos.descripcion),
    clave: `${datos.nombre_conexion.trim()}|${datos.ambiente}`,
    modificado_por: u.email,
    modificado_en: ahora,
  };
  const data = getRayfinClient().data;
  if (id) {
    await data.Conexion.update({ id }, fila);
  } else {
    await data.Conexion.create({ ...fila, creado_por: u.email, creado_en: ahora });
  }
}

// ---------------------------------------------------------------- Ambientes (workspace y service principal)

export interface ConfigAmbiente {
  id: string;
  ambiente: Ambiente;
  workspace_id: string;
  nombre_workspace?: string;
  nombre_sp?: string;
  kv_url?: string;
  secreto_client_id?: string;
  secreto_client_secret?: string;
  secreto_tenant?: string;
  ultima_accion?: string;
  ultimo_estado?: string;
  ultimo_resultado?: string;
  ultima_accion_por?: string;
  ultima_accion_en: Date | null;
  sp_object_id?: string;
  modificado_por: string;
  modificado_en: Date | null;
}

export interface DatosAmbiente {
  workspace_id: string;
  nombre_workspace?: string;
  nombre_sp?: string;
  kv_url?: string;
  secreto_client_id?: string;
  secreto_client_secret?: string;
  secreto_tenant?: string;
}

export async function listarAmbientes(): Promise<ConfigAmbiente[]> {
  const filas = await getRayfinClient()
    .data.Ambiente.select([
      'id', 'ambiente', 'workspace_id', 'nombre_workspace', 'nombre_sp', 'kv_url', 'secreto_client_id',
      'secreto_client_secret', 'secreto_tenant', 'ultima_accion', 'ultimo_estado', 'ultimo_resultado',
      'ultima_accion_por', 'ultima_accion_en', 'sp_object_id', 'modificado_por', 'modificado_en',
    ])
    .execute();
  return filas.map(
    (f) =>
      ({ ...f, ultima_accion_en: comoFecha(f.ultima_accion_en), modificado_en: comoFecha(f.modificado_en) }) as ConfigAmbiente,
  );
}

/**
 * Guarda el workspace del ambiente y dónde están los secretos de su service principal.
 * Cambiar el service principal no aplica nada hasta «Aplicar».
 */
export async function guardarAmbiente(ambiente: Ambiente, datos: DatosAmbiente, id?: string): Promise<void> {
  const u = usuarioActual();
  const texto = (s?: string) => s?.trim() || undefined;
  const fila = {
    workspace_id: datos.workspace_id.trim().toLowerCase(),
    nombre_workspace: texto(datos.nombre_workspace),
    nombre_sp: texto(datos.nombre_sp),
    kv_url: texto(datos.kv_url),
    secreto_client_id: texto(datos.secreto_client_id),
    secreto_client_secret: texto(datos.secreto_client_secret),
    secreto_tenant: texto(datos.secreto_tenant),
    modificado_por: u.email,
    modificado_en: new Date(),
  };
  const data = getRayfinClient().data;
  if (id) {
    await data.Ambiente.update({ id }, fila);
  } else {
    await data.Ambiente.create({ ...fila, ambiente });
  }
}

/** Lanza la verificación o la aplicación del service principal en el ambiente (corre en segundo plano). */
export async function ejecutarIdentidad(ambiente: Ambiente, modo: 'verificar' | 'aplicar'): Promise<void> {
  await getRayfinClient().functions.ejecutarIdentidad.invoke({ ambiente, modo });
}

/** Estado de la última verificación o aplicación; si terminó, la función guarda el resultado. */
export async function estadoIdentidad(ambiente: Ambiente): Promise<{ estado: string; resultado: string }> {
  return getRayfinClient().functions.estadoIdentidad.invoke({ ambiente });
}

// ---------------------------------------------------------------- Orígenes (registro de abreviaturas)

export interface SistemaOrigen {
  id: string;
  abreviatura: string;
  nombre: string;
  descripcion?: string;
  activo: boolean;
  modificado_por: string;
  modificado_en: Date | null;
}

export interface DatosOrigen {
  abreviatura: string;
  nombre: string;
  descripcion?: string;
  activo: boolean;
}

export async function listarOrigenes(): Promise<SistemaOrigen[]> {
  const filas = await getRayfinClient()
    .data.SistemaOrigen.select(['id', 'abreviatura', 'nombre', 'descripcion', 'activo', 'modificado_por', 'modificado_en'])
    .orderBy({ abreviatura: 'asc' })
    .execute();
  return filas.map(
    (f) => ({ ...f, activo: comoBool(f.activo), modificado_en: comoFecha(f.modificado_en) }) as SistemaOrigen,
  );
}

export async function guardarOrigen(datos: DatosOrigen, id?: string): Promise<void> {
  const u = usuarioActual();
  const ahora = new Date();
  const fila = {
    ...datos,
    abreviatura: datos.abreviatura.trim(),
    nombre: datos.nombre.trim(),
    descripcion: datos.descripcion?.trim() || undefined,
    modificado_por: u.email,
    modificado_en: ahora,
  };
  const data = getRayfinClient().data;
  if (id) {
    await data.SistemaOrigen.update({ id }, fila);
  } else {
    await data.SistemaOrigen.create({ ...fila, creado_por: u.email, creado_en: ahora });
  }
}

// ---------------------------------------------------------------- Tablas

export interface Tabla extends DatosTabla {
  id: string;
  id_origen?: string;
  activo_dev: boolean;
  owner_id: string;
  creado_por: string;
  creado_en: Date | null;
  modificado_por: string;
  modificado_en: Date | null;
}

const CAMPOS_TABLA = [
  'id', 'nombre', 'proyecto', 'origen', 'unidad_aplicativa', 'nombre_destino', 'tipo_origen', 'conector',
  'tipo_carga', 'campos_claves', 'columna_desempate', 'filtro_destino', 'columna_incremental', 'tipo_incremental',
  'solape', 'umbral_caida_volumen', 'perfil_computo', 'activo_dev', 'owner_id', 'creado_por', 'creado_en',
  'modificado_por', 'modificado_en',
] as const;

const CAMPOS_ORIGEN_BD = ['id', 'tabla_id', 'base', 'esquema', 'tabla', 'filtro_origen', 'usar_nolock'] as const;
const CAMPOS_ORIGEN_ARCHIVO = [
  'id', 'tabla_id', 'contenedor', 'carpeta', 'patron_archivo', 'formato', 'delimitador', 'con_encabezado', 'hoja_excel', 'coleccion_json',
] as const;

type FilaOrigenBD = { id: string; tabla_id: string; base: string; esquema: string; tabla: string; filtro_origen?: string; usar_nolock: unknown };
type FilaOrigenArchivo = {
  id: string;
  tabla_id: string;
  contenedor: string;
  carpeta?: string;
  patron_archivo?: string;
  formato: DatosTabla['formato'];
  delimitador?: string;
  con_encabezado: unknown;
  hoja_excel?: string;
  coleccion_json?: string;
};

function aTabla(f: Record<string, unknown>, o?: FilaOrigenBD, a?: FilaOrigenArchivo): Tabla {
  return {
    ...(f as unknown as Tabla),
    solape: f.solape === null || f.solape === undefined ? '' : Number(f.solape),
    umbral_caida_volumen:
      f.umbral_caida_volumen === null || f.umbral_caida_volumen === undefined ? '' : Number(f.umbral_caida_volumen),
    tipo_incremental: (f.tipo_incremental as Tabla['tipo_incremental']) ?? '',
    columna_desempate: (f.columna_desempate as string | null) ?? '',
    activo_dev: comoBool(f.activo_dev),
    creado_en: comoFecha(f.creado_en),
    modificado_en: comoFecha(f.modificado_en),
    id_origen: o?.id ?? a?.id,
    base: o?.base ?? '',
    esquema: o?.esquema ?? '',
    tabla: o?.tabla ?? '',
    filtro_origen: o?.filtro_origen ?? '',
    usar_nolock: comoBool(o?.usar_nolock),
    contenedor: a?.contenedor ?? '',
    carpeta: a?.carpeta ?? '',
    patron_archivo: a?.patron_archivo ?? '',
    formato: a?.formato ?? '',
    delimitador: a?.delimitador ?? '',
    con_encabezado: a ? comoBool(a.con_encabezado) : true,
    hoja_excel: a?.hoja_excel ?? '',
    coleccion_json: a?.coleccion_json ?? '',
  };
}

async function origenesBD(ids?: string[]): Promise<Map<string, FilaOrigenBD>> {
  let q = getRayfinClient().data.OrigenBaseDatos.select([...CAMPOS_ORIGEN_BD]);
  if (ids) q = q.where({ tabla_id: { in: ids } });
  const filas = (await q.execute()) as unknown as FilaOrigenBD[];
  return new Map(filas.map((o) => [o.tabla_id, o]));
}

async function origenesArchivo(ids?: string[]): Promise<Map<string, FilaOrigenArchivo>> {
  let q = getRayfinClient().data.OrigenArchivo.select([...CAMPOS_ORIGEN_ARCHIVO]);
  if (ids) q = q.where({ tabla_id: { in: ids } });
  const filas = (await q.execute()) as unknown as FilaOrigenArchivo[];
  return new Map(filas.map((o) => [o.tabla_id, o]));
}

export async function listarTablas(): Promise<Tabla[]> {
  const [filas, origenes, archivos] = await Promise.all([
    getRayfinClient().data.TablaIngesta.select([...CAMPOS_TABLA]).orderBy({ proyecto: 'asc' }).execute(),
    origenesBD(),
    origenesArchivo(),
  ]);
  return filas.map((f) =>
    aTabla(f as Record<string, unknown>, origenes.get(String(f.id)), archivos.get(String(f.id))),
  );
}

export async function obtenerTabla(id: string): Promise<Tabla | null> {
  const [f, origenes, archivos] = await Promise.all([
    getRayfinClient().data.TablaIngesta.select([...CAMPOS_TABLA]).where({ id: { eq: id } }).findFirst(),
    origenesBD([id]),
    origenesArchivo([id]),
  ]);
  return f ? aTabla(f as Record<string, unknown>, origenes.get(id), archivos.get(id)) : null;
}

const opcional = (v?: string) => (v?.trim() ? v.trim() : undefined);

/**
 * Alta (queda activa en DEV) o modificación. Guarda la parte común y la extensión del origen.
 * Devuelve el id de la tabla.
 */
export async function guardarTabla(datos: DatosTabla, id?: string, idOrigen?: string): Promise<string> {
  const u = usuarioActual();
  const ahora = new Date();
  const incremental = opcional(datos.columna_incremental);
  const comun = {
    nombre: camelToSnake(datos.nombre.trim()),
    proyecto: camelToSnake(datos.proyecto.trim()),
    origen: datos.origen,
    unidad_aplicativa: opcional(datos.unidad_aplicativa),
    nombre_destino: opcional(datos.nombre_destino),
    tipo_origen: datos.tipo_origen,
    conector: datos.conector,
    tipo_carga: datos.tipo_carga as TipoCarga,
    campos_claves: opcional(datos.campos_claves),
    columna_desempate: datos.tipo_carga === 'merge' ? opcional(datos.columna_desempate) : undefined,
    filtro_destino: opcional(datos.filtro_destino),
    umbral_caida_volumen:
      datos.tipo_carga === 'full' && datos.umbral_caida_volumen !== '' && datos.umbral_caida_volumen !== undefined
        ? Number(datos.umbral_caida_volumen)
        : undefined,
    columna_incremental: incremental,
    tipo_incremental: incremental && datos.tipo_incremental ? datos.tipo_incremental : undefined,
    solape: incremental && datos.solape !== '' && datos.solape !== undefined ? Number(datos.solape) : undefined,
    perfil_computo: datos.perfil_computo,
    clave: claveTabla(datos),
    modificado_por: u.email,
    modificado_en: ahora,
  };
  const data = getRayfinClient().data;
  let tablaId = id;
  if (tablaId) {
    await data.TablaIngesta.update({ id: tablaId }, comun);
  } else {
    const creada = await data.TablaIngesta.create({
      ...comun,
      activo_dev: true,
      owner_id: u.id,
      creado_por: u.email,
      creado_en: ahora,
    });
    tablaId = creada.id;
  }
  if (esBaseDatos(datos.tipo_origen)) {
    const origen = {
      base: datos.base.trim(),
      esquema: datos.esquema.trim(),
      tabla: datos.tabla.trim(),
      filtro_origen: opcional(datos.filtro_origen),
      usar_nolock: datos.usar_nolock,
    };
    if (idOrigen) {
      await data.OrigenBaseDatos.update({ id: idOrigen }, origen);
    } else {
      await data.OrigenBaseDatos.create({ ...origen, tabla_id: tablaId, owner_id: u.id });
    }
  }
  if (esArchivo(datos.tipo_origen)) {
    const csv = datos.formato === 'CSV';
    const conEncabezado = csv || datos.formato === 'EXCEL';
    const origen = {
      contenedor: (datos.contenedor ?? '').trim(),
      carpeta: opcional(datos.carpeta),
      patron_archivo: opcional(datos.patron_archivo),
      formato: datos.formato as FormatoArchivo,
      delimitador: csv ? opcional(datos.delimitador) : undefined,
      con_encabezado: conEncabezado ? !!datos.con_encabezado : false,
      hoja_excel: datos.formato === 'EXCEL' ? opcional(datos.hoja_excel) : undefined,
      coleccion_json: datos.formato === 'JSON' ? opcional(datos.coleccion_json) : undefined,
    };
    if (idOrigen) {
      await data.OrigenArchivo.update({ id: idOrigen }, origen);
    } else {
      await data.OrigenArchivo.create({ ...origen, tabla_id: tablaId, owner_id: u.id });
    }
  }
  return tablaId;
}

export async function cambiarActivoDev(id: string, activo: boolean): Promise<void> {
  const u = usuarioActual();
  await getRayfinClient().data.TablaIngesta.update(
    { id },
    { activo_dev: activo, modificado_por: u.email, modificado_en: new Date() },
  );
}

// ---------------------------------------------------------------- Habilitación PROD

export interface Habilitacion {
  id: string;
  tabla_id: string;
  activo: boolean;
  habilitado_por: string;
  habilitado_en: Date | null;
  comentario?: string;
}

export async function listarHabilitaciones(): Promise<Map<string, Habilitacion>> {
  const filas = await getRayfinClient()
    .data.HabilitacionProd.select(['id', 'tabla_id', 'activo', 'habilitado_por', 'habilitado_en', 'comentario'])
    .execute();
  return new Map(
    filas.map((f) => [
      f.tabla_id as string,
      { ...(f as unknown as Habilitacion), activo: comoBool(f.activo), habilitado_en: comoFecha(f.habilitado_en) },
    ]),
  );
}

export async function cambiarHabilitacionProd(tablaId: string, activo: boolean, existente?: Habilitacion): Promise<void> {
  const u = usuarioActual();
  const data = getRayfinClient().data;
  const fila = { activo, habilitado_por: u.email, habilitado_en: new Date() };
  if (existente) {
    await data.HabilitacionProd.update({ id: existente.id }, fila);
  } else {
    await data.HabilitacionProd.create({ tabla_id: tablaId, ...fila });
  }
}

// ---------------------------------------------------------------- Horarios

export interface Horario {
  id: string;
  tabla_id: string;
  ambiente: Ambiente;
  hora_minuto: string;
  activo: boolean;
}

export async function listarHorarios(tablaId: string): Promise<Horario[]> {
  const filas = await getRayfinClient()
    .data.Horario.select(['id', 'tabla_id', 'ambiente', 'hora_minuto', 'activo'])
    .where({ tabla_id: { eq: tablaId } })
    .orderBy({ hora_minuto: 'asc' })
    .execute();
  return filas.map((f) => ({ ...(f as unknown as Horario), activo: comoBool(f.activo) }));
}

export async function agregarHorario(tablaId: string, horaMinuto: string): Promise<void> {
  const u = usuarioActual();
  await getRayfinClient().data.Horario.create({
    tabla_id: tablaId,
    ambiente: 'PROD',
    hora_minuto: horaMinuto,
    activo: true,
    owner_id: u.id,
    clave: `${tablaId}|PROD|${horaMinuto}`,
  });
}

export async function eliminarHorario(id: string): Promise<void> {
  await getRayfinClient().data.Horario.delete({ id });
}

/** Cambia el perfil de cómputo de una tabla (por ejemplo, al aplicar el perfil sugerido). */
export async function cambiarPerfil(tablaId: string, perfil: DatosTabla['perfil_computo']): Promise<void> {
  const u = usuarioActual();
  await getRayfinClient().data.TablaIngesta.update(
    { id: tablaId },
    { perfil_computo: perfil, modificado_por: u.email, modificado_en: new Date() },
  );
}

/** Actualiza la programación del orquestador de PROD. Devuelve las horas programadas. */
export async function sincronizarProgramacion(): Promise<string[]> {
  const r = await getRayfinClient().functions.sincronizarProgramacion.invoke();
  return r.horas;
}

export async function obtenerProgramacion(): Promise<string[]> {
  const r = await getRayfinClient().functions.obtenerProgramacion.invoke();
  return r.horas;
}

// ---------------------------------------------------------------- Acciones

export async function lanzarCarga(tablaId: string, ambiente: Ambiente): Promise<string> {
  const r = await getRayfinClient().functions.lanzarCarga.invoke({ tablaId, ambiente });
  return r.jobInstanceId;
}

/** Estado de Fabric de una ejecución del orquestador (NotStarted, InProgress, Completed, Failed, Cancelled…). */
export interface EstadoJob {
  estado: string;
  fin?: string;
  error?: string;
}

export async function estadoCarga(jobInstanceId: string, ambiente: Ambiente): Promise<EstadoJob> {
  return getRayfinClient().functions.estadoCarga.invoke({ jobInstanceId, ambiente });
}

export const jobEnCurso = (estado: string) => estado === 'NotStarted' || estado === 'InProgress';

export interface ResultadoBaja {
  filasBorradas: string[];
  tablasBorradas: string[];
  tablasInexistentes: string[];
}

/** Da de baja una tabla (solo administradores). Con `borrarDatos`, borra también Bronze, staging y Silver. */
export async function darDeBajaTabla(tablaId: string, borrarDatos: boolean): Promise<ResultadoBaja> {
  return getRayfinClient().functions.darDeBajaTabla.invoke({ tablaId, borrarDatos });
}

/** Proyectos ya usados por otras tablas (sugerencias del formulario). */
export async function listarProyectos(): Promise<string[]> {
  const tablas = await getRayfinClient().data.TablaIngesta.select(['proyecto']).execute();
  return [...new Set(tablas.map((t) => String(t.proyecto)))].sort();
}

/** Perfil de cómputo disponible, con la configuración publicada de su environment. */
export interface PerfilDisponible {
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

let perfilesCache: Promise<PerfilDisponible[]> | null = null;

/** Perfiles disponibles (se consultan una vez por sesión de la app). */
export function listarPerfiles(): Promise<PerfilDisponible[]> {
  const p =
    perfilesCache ??
    getRayfinClient()
      .functions.listarPerfiles.invoke()
      .then((r) => r as unknown as PerfilDisponible[])
      .catch((err: unknown) => {
        perfilesCache = null;
        throw err;
      });
  perfilesCache = p;
  return p;
}

/** Texto corto para un perfil: "small · pool_int_small · nodos Small (4 vCores, 32 GB), hasta 2 executors". */
export function describirPerfil(p: PerfilDisponible): string {
  const nodo = p.tamanoNodo ? `nodos ${p.tamanoNodo}${p.vCoresNodo ? ` (${p.vCoresNodo} vCores, ${p.memoriaNodo})` : ''}` : null;
  return [p.perfil, p.pool, nodo, p.maxExecutors ? `hasta ${p.maxExecutors} executors` : null]
    .filter(Boolean)
    .join(' · ');
}
