export const fmtFecha = (d: Date | null | undefined): string =>
  d
    ? d.toLocaleString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
    : '—';

/** Fecha corta para tablas: `24/11 21:48` (24 h, hora de Argentina). */
export const fmtFechaCorta = (d: Date | null | undefined): string =>
  d
    ? d.toLocaleString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
    : '—';

export const fmtNum = (n: number | null | undefined): string =>
  n === null || n === undefined ? '—' : n.toLocaleString('es-AR');

export function fmtDuracion(inicio: Date | null, fin: Date | null): string {
  if (!inicio || !fin) return '—';
  const s = Math.round((fin.getTime() - inicio.getTime()) / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export const mensajeError = (err: unknown): string =>
  err instanceof Error ? err.message : 'Ocurrió un error inesperado.';
