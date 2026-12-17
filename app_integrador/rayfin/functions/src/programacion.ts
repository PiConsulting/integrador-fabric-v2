import { UserThrownError } from '@microsoft/fabric-user-data-functions';
/**
 * Programación del orquestador de PROD a partir de los horarios de la app. La aplica `nb_int_identidad`
 * (modo programar) a nombre del service principal; acá solo se calculan las horas y se lee lo programado.
 * Solo corren automáticamente las tablas habilitadas en PROD (DEV es solo manual).
 */

export const ZONA_HORARIA = 'Argentina Standard Time';
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Máximo de horarios por programación diaria de Fabric. */
export const MAX_HORARIOS = 100;

export interface HorarioFila {
  tabla_id: string;
  ambiente: string;
  hora_minuto: string;
  activo: unknown;
}

export interface HabilitacionFila {
  tabla_id: string;
  activo: unknown;
}

const esVerdadero = (v: unknown) => v === true || String(v) === 'true';

/** Horas distintas (HH:mm, ordenadas) de los horarios PROD activos de tablas habilitadas en PROD. */
export function horasProgramadas(horarios: HorarioFila[], habilitaciones: HabilitacionFila[]): string[] {
  const habilitadas = new Set(habilitaciones.filter((h) => esVerdadero(h.activo)).map((h) => h.tabla_id.toLowerCase()));
  const horas = new Set(
    horarios
      .filter((h) => h.ambiente === 'PROD' && esVerdadero(h.activo) && HORA.test(h.hora_minuto))
      .filter((h) => habilitadas.has(h.tabla_id.toLowerCase()))
      .map((h) => h.hora_minuto),
  );
  const lista = [...horas].sort();
  if (lista.length > MAX_HORARIOS) {
    throw new UserThrownError(`Hay ${lista.length} horarios distintos; Fabric admite hasta ${MAX_HORARIOS} por programación.`);
  }
  return lista;
}

interface Programacion {
  id: string;
  enabled: boolean;
  configuration?: { type?: string; times?: string[] };
}

async function fabric(token: string, metodo: string, url: string, cuerpo?: unknown): Promise<Response> {
  const r = await fetch(`https://api.fabric.microsoft.com/v1${url}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  if (!r.ok) {
    const detalle = (await r.text()).slice(0, 300);
    throw new UserThrownError(`Fabric respondió ${r.status} en ${metodo} programación: ${detalle}`);
  }
  return r;
}

export async function leerProgramacion(token: string, workspaceId: string, pipelineId: string): Promise<Programacion[]> {
  const r = await fabric(token, 'GET', `/workspaces/${workspaceId}/items/${pipelineId}/jobs/Pipeline/schedules`);
  return ((await r.json()) as { value?: Programacion[] }).value ?? [];
}
