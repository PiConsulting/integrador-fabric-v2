import { destinos, origenLegible } from '@/lib/reglas';
import type { Tabla } from '@/services/integrador';
import type { Ejecucion } from '@/services/monitoreo';

/** Una tabla activa sin carga OK hace más que esto se considera desactualizada. */
export const HORAS_DESACTUALIZADA = 26;
/** Una carga en curso hace más que esto se considera colgada. */
export const MINUTOS_COLGADA = 60;

export const FILTROS_TABLAS = [
  { id: 'todas', etiqueta: 'Todas' },
  { id: 'error', etiqueta: 'Con error' },
  { id: 'en_curso', etiqueta: 'En curso' },
  { id: 'pausadas', etiqueta: 'Pausadas' },
  { id: 'sin_carga', etiqueta: 'Sin carga reciente' },
] as const;
export type FiltroTablas = (typeof FILTROS_TABLAS)[number]['id'];

export const ORDENES_TABLAS = ['origen', 'destino', 'ultima'] as const;
export type OrdenTablas = (typeof ORDENES_TABLAS)[number];
export type Direccion = 'asc' | 'desc';

/** Estado de carga de una tabla según el log (y las cargas lanzadas desde la app). */
export interface EstadoCargaTabla {
  /** Última ejecución de la tabla. */
  ultima?: Ejecucion;
  /** Fin de la última ejecución OK. */
  ultimoOk?: Date | null;
  enCurso: boolean;
}

/** Última ejecución y último fin OK por tabla (clave: id en minúsculas). Espera las ejecuciones más recientes primero. */
export function estadosDelLog(ejecuciones: Ejecucion[]): Map<string, { ultima: Ejecucion; ultimoOk: Date | null }> {
  const m = new Map<string, { ultima: Ejecucion; ultimoOk: Date | null }>();
  for (const e of ejecuciones) {
    if (!e.idTabla) continue;
    const k = e.idTabla.toLowerCase();
    const actual = m.get(k) ?? { ultima: e, ultimoOk: null };
    if (!actual.ultimoOk && e.estado === 'OK' && e.fin) actual.ultimoOk = e.fin;
    m.set(k, actual);
  }
  return m;
}

/** La ejecución figura en curso en el log y no está colgada (las colgadas no bloquean una nueva carga). */
export const enCursoEnLog = (e: Ejecucion | undefined, ahora: number): boolean =>
  e?.estado === 'EN_CURSO' && (e.inicio?.getTime() ?? 0) >= ahora - MINUTOS_COLGADA * 60 * 1000;

export function cumpleFiltro(filtro: FiltroTablas, t: Tabla, e: EstadoCargaTabla, ahora: number): boolean {
  switch (filtro) {
    case 'error':
      return !e.enCurso && e.ultima?.estado === 'ERROR';
    case 'en_curso':
      return e.enCurso;
    case 'pausadas':
      return !t.activo_dev;
    case 'sin_carga':
      return t.activo_dev && (!e.ultimoOk || e.ultimoOk.getTime() < ahora - HORAS_DESACTUALIZADA * 3600 * 1000);
    default:
      return true;
  }
}

export function contarFiltros(
  tablas: Tabla[],
  estado: (t: Tabla) => EstadoCargaTabla,
  ahora: number,
): Record<FiltroTablas, number> {
  const r = Object.fromEntries(FILTROS_TABLAS.map((f) => [f.id, 0])) as Record<FiltroTablas, number>;
  for (const t of tablas) {
    const e = estado(t);
    for (const f of FILTROS_TABLAS) if (cumpleFiltro(f.id, t, e, ahora)) r[f.id]++;
  }
  return r;
}

/** Texto de búsqueda libre sobre los datos de la tabla. */
export function coincideBusqueda(t: Tabla, texto: string): boolean {
  const f = texto.trim().toLowerCase();
  if (!f) return true;
  return [
    t.proyecto, t.origen ?? '', t.nombre, t.base, t.esquema, t.tabla, t.nombre_destino ?? '', t.contenedor ?? '',
    t.carpeta ?? '', t.patron_archivo ?? '',
  ].some((x) => x.toLowerCase().includes(f));
}

export function ordenarTablas(
  tablas: Tabla[],
  estado: (t: Tabla) => EstadoCargaTabla,
  orden: OrdenTablas,
  dir: Direccion,
): Tabla[] {
  const signo = dir === 'asc' ? 1 : -1;
  const texto = (t: Tabla) => (orden === 'origen' ? origenLegible(t) : (destinos(t)?.silver ?? '')).toLowerCase();
  const fecha = (t: Tabla) => {
    const u = estado(t).ultima;
    return (u?.fin ?? u?.inicio)?.getTime() ?? 0;
  };
  return [...tablas].sort((a, b) =>
    orden === 'ultima' ? signo * (fecha(a) - fecha(b)) : signo * texto(a).localeCompare(texto(b), 'es'),
  );
}

export function paginar<T>(
  items: T[],
  pagina: number,
  porPagina: number,
): { items: T[]; pagina: number; paginas: number; desde: number; hasta: number; total: number } {
  const total = items.length;
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  const p = Math.min(Math.max(1, Math.floor(pagina) || 1), paginas);
  const inicio = (p - 1) * porPagina;
  const fin = Math.min(inicio + porPagina, total);
  return { items: items.slice(inicio, fin), pagina: p, paginas, desde: total ? inicio + 1 : 0, hasta: fin, total };
}
