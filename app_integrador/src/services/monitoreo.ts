import type { Ambiente } from '../../rayfin/data/dominios';

import { getRayfinClient } from './rayfinClient';

/**
 * Tablas del log de cada ambiente (rayfin.yml). Rayfin exige nombres de entidad únicos entre conectores: las de PROD
 * llevan el sufijo Prod, con las mismas columnas.
 */
const tablasDe = (conector: 'logdev' | 'logprod') => {
  const c = getRayfinClient().connectors;
  if (conector === 'logdev') return c.logdev;
  type Dev = typeof c.logdev;
  return {
    TIntLogEventos: c.logprod.TIntLogEventosProd as unknown as Dev['TIntLogEventos'],
    TIntMetricasSpark: c.logprod.TIntMetricasSparkProd as unknown as Dev['TIntMetricasSpark'],
    TIntPerfilSugerido: c.logprod.TIntPerfilSugeridoProd as unknown as Dev['TIntPerfilSugerido'],
  };
};
type TablasLog = ReturnType<typeof tablasDe>;

/**
 * Con un solo workspace los dos conectores apuntan al mismo SQL endpoint, y Fabric publica en la API GraphQL las tablas
 * de uno solo (el último que se aplicó). Si faltan las del ambiente pedido se usan las del otro: es la misma tabla y
 * las consultas del log filtran por la columna ambiente. Se recuerda para no repetir el intento.
 */
const sustituto: Partial<Record<Ambiente, 'logdev' | 'logprod'>> = {};
const NO_EXISTE = /does not exist on the type `Query`/i;

export async function conLog<T>(ambiente: Ambiente, consulta: (t: TablasLog) => Promise<T>): Promise<T> {
  const propio = ambiente === 'PROD' ? 'logprod' : 'logdev';
  const conector = sustituto[ambiente] ?? propio;
  try {
    return await consulta(tablasDe(conector));
  } catch (err) {
    if (conector !== propio || !NO_EXISTE.test(err instanceof Error ? err.message : String(err))) throw err;
    const otro = propio === 'logdev' ? 'logprod' : 'logdev';
    sustituto[ambiente] = otro;
    return consulta(tablasDe(otro));
  }
}

/** Evento de `t_int_log_eventos` (contrato, sección 3). */
export interface EventoLog {
  idEvento: string;
  idEjecucion: string;
  idTabla?: string;
  runId?: string;
  runIdPadre?: string;
  proceso?: string;
  capa?: string;
  tipoEvento?: string;
  estado?: string;
  triggerType?: string;
  ambiente?: string;
  tablaOrigen?: string;
  tablaDestino?: string;
  fechaInicio: Date | null;
  fechaFin: Date | null;
  registrosLeidos?: number;
  registrosInsertados?: number;
  registrosActualizados?: number;
  registrosBorrados?: number;
  codigoError?: string;
  mensajeError?: string;
  detalle?: string;
  registradoEn: Date | null;
}

const CAMPOS = [
  'idEvento', 'idEjecucion', 'idTabla', 'runId', 'runIdPadre', 'proceso', 'capa', 'tipoEvento',
  'estado', 'triggerType', 'ambiente', 'tablaOrigen', 'tablaDestino', 'fechaInicio', 'fechaFin',
  'registrosLeidos', 'registrosInsertados', 'registrosActualizados', 'registrosBorrados',
  'codigoError', 'mensajeError', 'detalle', 'registradoEn',
] as const;

/**
 * El log guarda fecha y hora de Argentina sin zona (contrato, D03), pero el
 * endpoint las devuelve como si fueran UTC. Se reinterpretan como UTC-3.
 */
export const fechaLogAr = (v: unknown): Date | null => {
  if (!v) return null;
  const s = String(v).replace(/(Z|[+-]00:?00)$/, '');
  return new Date(`${s}-03:00`);
};
const fecha = fechaLogAr;

function aEvento(f: Record<string, unknown>): EventoLog {
  return {
    ...(f as unknown as EventoLog),
    fechaInicio: fecha(f.fechaInicio),
    fechaFin: fecha(f.fechaFin),
    registradoEn: fecha(f.registradoEn),
  };
}

/** Eventos de una tabla en los ambientes pedidos, más recientes primero. */
export async function eventosDeTabla(idTabla: string, ambientes: Ambiente[], limite = 300): Promise<EventoLog[]> {
  const porAmbiente = await Promise.all(
    ambientes.map((ambiente) =>
      conLog(ambiente, (t) => t
        .TIntLogEventos.select([...CAMPOS])
        .where({ idTabla: { eq: idTabla }, ambiente: { eq: ambiente } })
        .orderBy({ registradoEn: 'desc' })
        .first(limite)
        .execute()),
    ),
  );
  return porAmbiente
    .flat()
    .map((f) => aEvento(f as Record<string, unknown>))
    .sort((a, b) => (b.registradoEn?.getTime() ?? 0) - (a.registradoEn?.getTime() ?? 0))
    .slice(0, limite);
}

/** Eventos recientes de todo el integrador en un ambiente, para el tablero. */
export async function eventosRecientes(ambiente: Ambiente, desde: Date, limite = 5000): Promise<EventoLog[]> {
  const filas = await conLog(ambiente, (t) => t
    .TIntLogEventos.select([...CAMPOS])
    .where({ registradoEn: { gte: desde }, ambiente: { eq: ambiente } })
    .orderBy({ registradoEn: 'desc' })
    .first(limite)
    .execute());
  return filas.map((f) => aEvento(f as Record<string, unknown>));
}

/** Una corrida de una tabla en una capa: el INICIO con su FIN (si llegó) y los avisos. */
export interface Corrida {
  idEjecucion: string;
  idTabla?: string;
  capa: string;
  ambiente?: string;
  inicio: Date | null;
  fin: Date | null;
  estado: 'OK' | 'ERROR' | 'EN_CURSO';
  leidos?: number;
  insertados?: number;
  actualizados?: number;
  borrados?: number;
  codigoError?: string;
  mensajeError?: string;
  diferencias?: number;
  avisos: string[];
  sinDatos: boolean;
  /** MANUAL o SCHEDULED, según el log. */
  disparo?: string;
  /** completa o incremental (Bronze y Silver). */
  modoLectura?: string;
}

function parseDetalle(d?: string): Record<string, unknown> {
  if (!d) return {};
  try {
    return JSON.parse(d) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function agruparCorridas(eventos: EventoLog[]): Corrida[] {
  const grupos = new Map<string, EventoLog[]>();
  for (const e of eventos) {
    const k = `${e.idEjecucion}|${e.capa}`;
    grupos.set(k, [...(grupos.get(k) ?? []), e]);
  }
  const corridas: Corrida[] = [];
  for (const evs of grupos.values()) {
    const ini = evs.find((e) => e.tipoEvento === 'INICIO');
    const fin = evs.find((e) => e.tipoEvento === 'FIN');
    const base = fin ?? ini ?? evs[0];
    const det = parseDetalle(fin?.detalle);
    const reconc = det.reconciliacion as { diferencias?: number } | undefined;
    const avisos = evs
      .filter((e) => e.tipoEvento === 'AVISO')
      .map((e) => {
        const d = parseDetalle(e.detalle);
        const cols = d.columnas_solo_bronze as string[] | undefined;
        if (cols) return `Columnas nuevas solo en Bronze: ${cols.join(', ')}`;
        const tipos = d.tipos_a_revisar as { columna: string; tipo: string; motivo: string }[] | undefined;
        if (tipos) return `Tipos a revisar: ${tipos.map((t) => `${t.columna} (${t.tipo}): ${t.motivo}`).join('; ')}`;
        const omitidas = d.tablas_omitidas as Record<string, string> | undefined;
        if (omitidas) return `Tablas omitidas (ya tenían una carga en curso): ${Object.keys(omitidas).length}`;
        const invalidas = d.tablas_invalidas as Record<string, string[]> | undefined;
        if (invalidas) {
          return `Tablas inválidas: ${Object.entries(invalidas).map(([t, e]) => `${t}: ${e.join('; ')}`).join(' | ')}`;
        }
        return e.detalle ?? 'Aviso';
      });
    corridas.push({
      idEjecucion: base.idEjecucion,
      idTabla: base.idTabla,
      capa: base.capa ?? '',
      ambiente: base.ambiente,
      inicio: ini?.fechaInicio ?? base.fechaInicio,
      fin: fin?.fechaFin ?? null,
      estado: fin ? (fin.estado === 'OK' ? 'OK' : 'ERROR') : 'EN_CURSO',
      leidos: fin?.registrosLeidos,
      insertados: fin?.registrosInsertados,
      actualizados: fin?.registrosActualizados,
      borrados: fin?.registrosBorrados,
      codigoError: fin?.codigoError,
      mensajeError: fin?.mensajeError,
      diferencias: reconc?.diferencias,
      avisos,
      sinDatos: det.sin_datos === true,
      disparo: base.triggerType ?? ini?.triggerType,
      modoLectura: typeof det.modo_lectura === 'string' ? det.modo_lectura : undefined,
    });
  }
  return corridas.sort((a, b) => (b.inicio?.getTime() ?? 0) - (a.inicio?.getTime() ?? 0));
}

/** Una ejecución de una tabla: sus corridas de Bronze y Silver (y cualquier otra capa) juntas. */
export interface Ejecucion {
  idEjecucion: string;
  idTabla?: string;
  ambiente?: string;
  disparo?: string;
  /** El inicio más temprano de sus capas. */
  inicio: Date | null;
  /** El fin más tardío; `null` mientras alguna capa siga en curso. */
  fin: Date | null;
  /** ERROR si alguna capa falló; EN_CURSO si alguna sigue corriendo; si no, OK. */
  estado: Corrida['estado'];
  bronze?: Corrida;
  silver?: Corrida;
  /** Todas las capas, en orden de inicio. */
  capas: Corrida[];
}

/** Agrupa las corridas por ejecución y tabla, más recientes primero. */
export function agruparEjecuciones(corridas: Corrida[]): Ejecucion[] {
  const grupos = new Map<string, Corrida[]>();
  for (const c of corridas) {
    const k = `${c.idEjecucion}|${c.idTabla?.toLowerCase() ?? ''}`;
    grupos.set(k, [...(grupos.get(k) ?? []), c]);
  }
  const ejecuciones: Ejecucion[] = [];
  for (const cs of grupos.values()) {
    const capas = [...cs].sort((a, b) => (a.inicio?.getTime() ?? 0) - (b.inicio?.getTime() ?? 0));
    const inicios = capas.map((c) => c.inicio?.getTime()).filter((t): t is number => t !== undefined);
    const enCurso = capas.some((c) => c.estado === 'EN_CURSO');
    const fines = capas.map((c) => c.fin?.getTime()).filter((t): t is number => t !== undefined);
    ejecuciones.push({
      idEjecucion: capas[0].idEjecucion,
      idTabla: capas.find((c) => c.idTabla)?.idTabla,
      ambiente: capas.find((c) => c.ambiente)?.ambiente,
      disparo: capas.find((c) => c.disparo)?.disparo,
      inicio: inicios.length ? new Date(Math.min(...inicios)) : null,
      fin: !enCurso && fines.length ? new Date(Math.max(...fines)) : null,
      estado: capas.some((c) => c.estado === 'ERROR') ? 'ERROR' : enCurso ? 'EN_CURSO' : 'OK',
      bronze: capas.find((c) => c.capa === 'BRONZE'),
      silver: capas.find((c) => c.capa === 'SILVER'),
      capas,
    });
  }
  return ejecuciones.sort((a, b) => (b.inicio?.getTime() ?? 0) - (a.inicio?.getTime() ?? 0));
}

/** Disparo legible: Manual o Programado. */
export const textoDisparo = (d?: string): string =>
  d === 'SCHEDULED' ? 'Programado' : d === 'MANUAL' ? 'Manual' : (d ?? '—');

// ---------------------------------------------------------------- Cómputo Spark

/** Uso de Spark de una corrida de tabla (t_int_metricas_spark). */
export interface MetricaSpark {
  sparkAppId: string;
  idTabla?: string;
  fecha: Date | null;
  estadoSilver?: string;
  perfilComputo?: string;
  filasLeidas?: number;
  duracionSparkS?: number;
  nExecutors?: number;
  coresPorExecutor?: number;
  memPicoPct?: number;
  heapPicoGb?: number;
  spillDiscoMb?: number;
  gcPct?: number;
  cpuPct?: number;
}

const CAMPOS_METRICA = [
  'sparkAppId', 'idTabla', 'fecha', 'estadoSilver', 'perfilComputo', 'filasLeidas', 'duracionSparkS',
  'nExecutors', 'coresPorExecutor', 'memPicoPct', 'heapPicoGb', 'spillDiscoMb', 'gcPct', 'cpuPct',
] as const;

const num = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));

export async function metricasDeTabla(ambiente: Ambiente, idTabla: string, limite = 20): Promise<MetricaSpark[]> {
  const filas = await conLog(ambiente, (t) => t
    .TIntMetricasSpark.select([...CAMPOS_METRICA])
    .where({ idTabla: { eq: idTabla } })
    .orderBy({ fecha: 'desc' })
    .first(limite)
    .execute());
  return filas.map((f) => {
    const r = f as Record<string, unknown>;
    return {
      ...(r as unknown as MetricaSpark),
      fecha: fechaLogAr(r.fecha),
      memPicoPct: num(r.memPicoPct),
      heapPicoGb: num(r.heapPicoGb),
      spillDiscoMb: num(r.spillDiscoMb),
      gcPct: num(r.gcPct),
      cpuPct: num(r.cpuPct),
    };
  });
}

export type AccionPerfil = 'SUBIR' | 'BAJAR' | 'MANTENER' | 'REVISAR' | 'SIN_DATOS';

/** Perfil de cómputo sugerido por tabla (t_int_perfil_sugerido). */
export interface PerfilSugerido {
  idTabla: string;
  perfilActual?: string;
  perfilSugerido?: string;
  accion?: AccionPerfil;
  motivo?: string;
  corridasEvaluadas?: number;
  memPicoPctMax?: number;
  spillDiscoMbTotal?: number;
  actualizadoEn: Date | null;
}

export async function perfilesSugeridos(ambiente: Ambiente): Promise<Map<string, PerfilSugerido>> {
  const filas = await conLog(ambiente, (t) => t
    .TIntPerfilSugerido.select([
      'idTabla', 'perfilActual', 'perfilSugerido', 'accion', 'motivo', 'corridasEvaluadas',
      'memPicoPctMax', 'spillDiscoMbTotal', 'actualizadoEn',
    ])
    .execute());
  return new Map(
    filas.map((f) => {
      const r = f as Record<string, unknown>;
      const p: PerfilSugerido = {
        ...(r as unknown as PerfilSugerido),
        memPicoPctMax: num(r.memPicoPctMax),
        spillDiscoMbTotal: num(r.spillDiscoMbTotal),
        actualizadoEn: fechaLogAr(r.actualizadoEn),
      };
      return [String(r.idTabla).toLowerCase(), p];
    }),
  );
}

/** Hay un cambio de perfil para revisar (no incluye MANTENER ni SIN_DATOS). */
export const requiereCambio = (p?: PerfilSugerido): boolean =>
  !!p && (p.accion === 'SUBIR' || p.accion === 'BAJAR' || p.accion === 'REVISAR');
