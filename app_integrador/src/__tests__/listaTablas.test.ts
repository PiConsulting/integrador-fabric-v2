import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/rayfinClient', () => ({ getRayfinClient: vi.fn() }));

import {
  HORAS_DESACTUALIZADA,
  MINUTOS_COLGADA,
  coincideBusqueda,
  contarFiltros,
  cumpleFiltro,
  enCursoEnLog,
  estadosDelLog,
  ordenarTablas,
  paginar,
  type EstadoCargaTabla,
} from '@/lib/listaTablas';
import type { Tabla } from '@/services/integrador';
import type { Ejecucion } from '@/services/monitoreo';

const AHORA = new Date('2026-11-25T12:00:00Z').getTime();
const haceHoras = (h: number) => new Date(AHORA - h * 3600 * 1000);

const tabla = (p: Partial<Tabla>): Tabla =>
  ({
    id: 'a',
    nombre: 'dim_clientes',
    proyecto: 'ventas',
    origen: 'erp',
    tipo_origen: 'SQLSERVER',
    conector: 'DW',
    tipo_carga: 'full',
    perfil_computo: 'medium',
    base: 'dw',
    esquema: 'dbo',
    tabla: 'Clientes',
    usar_nolock: false,
    activo_dev: true,
    owner_id: 'u1',
    ...p,
  }) as Tabla;

const ejecucion = (p: Partial<Ejecucion>): Ejecucion => ({
  idEjecucion: 'e1',
  idTabla: 'a',
  inicio: null,
  fin: null,
  estado: 'OK',
  capas: [],
  ...p,
});

describe('estadosDelLog', () => {
  it('toma la última ejecución y el último fin OK de cada tabla', () => {
    const m = estadosDelLog([
      ejecucion({ idEjecucion: 'e3', idTabla: 'A', estado: 'ERROR', inicio: haceHoras(1) }),
      ejecucion({ idEjecucion: 'e2', idTabla: 'a', estado: 'OK', fin: haceHoras(5) }),
      ejecucion({ idEjecucion: 'e1', idTabla: 'a', estado: 'OK', fin: haceHoras(30) }),
    ]);
    expect(m.get('a')?.ultima.idEjecucion).toBe('e3');
    expect(m.get('a')?.ultimoOk).toEqual(haceHoras(5));
  });
});

describe('enCursoEnLog', () => {
  it('no cuenta las cargas colgadas', () => {
    expect(enCursoEnLog(ejecucion({ estado: 'EN_CURSO', inicio: haceHoras(0.5) }), AHORA)).toBe(true);
    expect(enCursoEnLog(ejecucion({ estado: 'EN_CURSO', inicio: haceHoras(MINUTOS_COLGADA / 60 + 1) }), AHORA)).toBe(
      false,
    );
    expect(enCursoEnLog(ejecucion({ estado: 'OK', inicio: haceHoras(0.1) }), AHORA)).toBe(false);
    expect(enCursoEnLog(undefined, AHORA)).toBe(false);
  });
});

describe('filtros rápidos', () => {
  const activa = tabla({ id: 'a' });
  const pausada = tabla({ id: 'b', activo_dev: false });
  const reciente: EstadoCargaTabla = { enCurso: false, ultima: ejecucion({}), ultimoOk: haceHoras(2) };
  const vieja: EstadoCargaTabla = { enCurso: false, ultima: ejecucion({}), ultimoOk: haceHoras(HORAS_DESACTUALIZADA + 1) };
  const conError: EstadoCargaTabla = { enCurso: false, ultima: ejecucion({ estado: 'ERROR' }), ultimoOk: haceHoras(2) };

  it('aplica cada filtro', () => {
    expect(cumpleFiltro('todas', activa, reciente, AHORA)).toBe(true);
    expect(cumpleFiltro('error', activa, conError, AHORA)).toBe(true);
    expect(cumpleFiltro('error', activa, { ...conError, enCurso: true }, AHORA)).toBe(false);
    expect(cumpleFiltro('en_curso', activa, { ...reciente, enCurso: true }, AHORA)).toBe(true);
    expect(cumpleFiltro('pausadas', pausada, reciente, AHORA)).toBe(true);
    expect(cumpleFiltro('pausadas', activa, reciente, AHORA)).toBe(false);
    expect(cumpleFiltro('sin_carga', activa, vieja, AHORA)).toBe(true);
    expect(cumpleFiltro('sin_carga', activa, { enCurso: false }, AHORA)).toBe(true);
    expect(cumpleFiltro('sin_carga', activa, reciente, AHORA)).toBe(false);
    // Las pausadas tienen su propio filtro.
    expect(cumpleFiltro('sin_carga', pausada, vieja, AHORA)).toBe(false);
  });

  it('cuenta las tablas de cada filtro', () => {
    const estados: Record<string, EstadoCargaTabla> = { a: conError, b: vieja };
    expect(contarFiltros([activa, pausada], (t) => estados[t.id], AHORA)).toEqual({
      todas: 2,
      error: 1,
      en_curso: 0,
      pausadas: 1,
      sin_carga: 0,
    });
  });
});

describe('coincideBusqueda', () => {
  it('busca sin distinguir mayúsculas en origen, proyecto y tabla', () => {
    const t = tabla({});
    expect(coincideBusqueda(t, '')).toBe(true);
    expect(coincideBusqueda(t, 'CLIENTES')).toBe(true);
    expect(coincideBusqueda(t, 'ventas')).toBe(true);
    expect(coincideBusqueda(t, 'otra')).toBe(false);
  });
});

describe('ordenarTablas', () => {
  const t1 = tabla({ id: '1', esquema: 'dbo', tabla: 'Zonas', nombre: 'zonas' });
  const t2 = tabla({ id: '2', esquema: 'dbo', tabla: 'Articulos', nombre: 'articulos' });
  const t3 = tabla({ id: '3', esquema: 'dbo', tabla: 'Clientes', nombre: 'clientes' });
  const estados: Record<string, EstadoCargaTabla> = {
    '1': { enCurso: false, ultima: ejecucion({ fin: haceHoras(1) }) },
    '2': { enCurso: false },
    '3': { enCurso: false, ultima: ejecucion({ inicio: haceHoras(3) }) },
  };
  const estado = (t: Tabla) => estados[t.id];

  it('ordena por origen, destino y última carga', () => {
    expect(ordenarTablas([t1, t2, t3], estado, 'origen', 'asc').map((t) => t.id)).toEqual(['2', '3', '1']);
    expect(ordenarTablas([t1, t2, t3], estado, 'destino', 'desc').map((t) => t.id)).toEqual(['1', '3', '2']);
    expect(ordenarTablas([t1, t2, t3], estado, 'ultima', 'desc').map((t) => t.id)).toEqual(['1', '3', '2']);
  });

  it('no modifica la lista original', () => {
    const lista = [t1, t2];
    ordenarTablas(lista, estado, 'origen', 'asc');
    expect(lista).toEqual([t1, t2]);
  });
});

describe('paginar', () => {
  const items = Array.from({ length: 60 }, (_, i) => i);

  it('devuelve la página pedida con su rango', () => {
    expect(paginar(items, 2, 25)).toMatchObject({ pagina: 2, paginas: 3, desde: 26, hasta: 50, total: 60 });
    expect(paginar(items, 3, 25).items).toHaveLength(10);
  });

  it('corrige páginas fuera de rango', () => {
    expect(paginar(items, 9, 25).pagina).toBe(3);
    expect(paginar(items, 0, 25).pagina).toBe(1);
    expect(paginar(items, Number.NaN, 25).pagina).toBe(1);
    expect(paginar([], 1, 25)).toMatchObject({ pagina: 1, paginas: 1, desde: 0, hasta: 0, total: 0 });
  });
});
