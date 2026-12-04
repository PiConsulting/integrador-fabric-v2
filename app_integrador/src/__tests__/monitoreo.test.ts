import { describe, expect, it, vi } from 'vitest';

vi.mock('@/services/rayfinClient', () => ({ getRayfinClient: vi.fn() }));

import { getRayfinClient } from '@/services/rayfinClient';
import { agruparCorridas, agruparEjecuciones, conLog, fechaLogAr, textoDisparo, type Corrida, type EventoLog } from '@/services/monitoreo';

const ev = (p: Partial<EventoLog>): EventoLog => ({
  idEvento: crypto.randomUUID(),
  idEjecucion: 'e1',
  fechaInicio: null,
  fechaFin: null,
  registradoEn: null,
  ...p,
});

describe('fechaLogAr', () => {
  it('interpreta la hora del log como hora de Argentina', () => {
    // 16:08 de Argentina son las 19:08 UTC.
    expect(fechaLogAr('2026-11-19T16:08:00.751Z')?.toISOString()).toBe('2026-11-19T19:08:00.751Z');
    expect(fechaLogAr('2026-11-19T16:08:00')?.toISOString()).toBe('2026-11-19T19:08:00.000Z');
    expect(fechaLogAr(null)).toBeNull();
  });
});

describe('agruparCorridas', () => {
  it('junta INICIO, FIN y AVISO de la misma ejecución y capa', () => {
    const ini = new Date('2026-11-19T19:00:00Z');
    const fin = new Date('2026-11-19T19:00:11Z');
    const corridas = agruparCorridas([
      ev({ capa: 'SILVER', tipoEvento: 'INICIO', estado: 'EN_PROCESO', idTabla: 't1', fechaInicio: ini }),
      ev({ capa: 'SILVER', tipoEvento: 'AVISO', estado: 'OK', idTabla: 't1', detalle: '{"columnas_solo_bronze":["nueva"]}' }),
      ev({
        capa: 'SILVER', tipoEvento: 'FIN', estado: 'OK', idTabla: 't1', fechaInicio: ini, fechaFin: fin,
        registrosLeidos: 109, registrosInsertados: 109, detalle: '{"reconciliacion":{"filas_lote":109,"diferencias":0}}',
      }),
      ev({ idEjecucion: 'e1', capa: 'BRONZE', tipoEvento: 'INICIO', estado: 'EN_PROCESO', idTabla: 't1', fechaInicio: ini }),
    ]);
    const silver = corridas.find((c) => c.capa === 'SILVER')!;
    expect(silver).toMatchObject({ estado: 'OK', idTabla: 't1', leidos: 109, insertados: 109, diferencias: 0 });
    expect(silver.avisos).toEqual(['Columnas nuevas solo en Bronze: nueva']);
    expect(corridas.find((c) => c.capa === 'BRONZE')?.estado).toBe('EN_CURSO');
  });

  it('muestra los tipos a revisar de la primera carga', () => {
    const [c] = agruparCorridas([
      ev({
        capa: 'SILVER', tipoEvento: 'AVISO', estado: 'OK', idTabla: 't1',
        detalle: '{"tipos_a_revisar":[{"columna":"fecha","tipo":"date","motivo":"fecha ambigua"}]}',
      }),
    ]);
    expect(c.avisos).toEqual(['Tipos a revisar: fecha (date): fecha ambigua']);
  });

  it('marca ERROR con su código y mensaje', () => {
    const [c] = agruparCorridas([
      ev({ capa: 'SILVER', tipoEvento: 'INICIO', estado: 'EN_PROCESO' }),
      ev({ capa: 'SILVER', tipoEvento: 'FIN', estado: 'ERROR', codigoError: 'SCHEMA_MISMATCH', mensajeError: 'boom' }),
    ]);
    expect(c).toMatchObject({ estado: 'ERROR', codigoError: 'SCHEMA_MISMATCH', mensajeError: 'boom' });
  });
});

const corrida = (p: Partial<Corrida>): Corrida => ({
  idEjecucion: 'e1',
  idTabla: 't1',
  capa: 'SILVER',
  inicio: null,
  fin: null,
  estado: 'OK',
  avisos: [],
  sinDatos: false,
  ...p,
});
const h = (hhmm: string) => new Date(`2026-11-19T${hhmm}:00Z`);

describe('agruparEjecuciones', () => {
  it('junta Bronze y Silver de la misma ejecución en una fila', () => {
    const [e, ...resto] = agruparEjecuciones([
      corrida({ capa: 'SILVER', inicio: h('10:05'), fin: h('10:09'), insertados: 5, disparo: 'MANUAL' }),
      corrida({ capa: 'BRONZE', inicio: h('10:00'), fin: h('10:04'), leidos: 7, ambiente: 'DEV' }),
    ]);
    expect(resto).toEqual([]);
    expect(e).toMatchObject({ idEjecucion: 'e1', idTabla: 't1', estado: 'OK', ambiente: 'DEV', disparo: 'MANUAL' });
    expect(e.inicio).toEqual(h('10:00'));
    expect(e.fin).toEqual(h('10:09'));
    expect(e.bronze?.leidos).toBe(7);
    expect(e.silver?.insertados).toBe(5);
    expect(e.capas.map((c) => c.capa)).toEqual(['BRONZE', 'SILVER']);
  });

  it('error en una capa marca la ejecución con error; en curso deja el fin vacío', () => {
    const ejecuciones = agruparEjecuciones([
      corrida({ idEjecucion: 'e1', capa: 'BRONZE', estado: 'ERROR', inicio: h('08:00'), fin: h('08:01') }),
      corrida({ idEjecucion: 'e2', capa: 'BRONZE', estado: 'OK', inicio: h('09:00'), fin: h('09:01') }),
      corrida({ idEjecucion: 'e2', capa: 'SILVER', estado: 'EN_CURSO', inicio: h('09:02') }),
    ]);
    expect(ejecuciones.map((e) => [e.idEjecucion, e.estado])).toEqual([
      ['e2', 'EN_CURSO'],
      ['e1', 'ERROR'],
    ]);
    expect(ejecuciones[0].fin).toBeNull();
    expect(ejecuciones[1].silver).toBeUndefined();
  });

  it('separa tablas distintas de la misma ejecución del orquestador', () => {
    const ejecuciones = agruparEjecuciones([
      corrida({ idTabla: 't1', inicio: h('10:00') }),
      corrida({ idTabla: 'T2', inicio: h('10:01') }),
    ]);
    expect(ejecuciones.map((e) => e.idTabla)).toEqual(['T2', 't1']);
  });
});

describe('textoDisparo', () => {
  it('traduce el disparo del log', () => {
    expect(textoDisparo('SCHEDULED')).toBe('Programado');
    expect(textoDisparo('MANUAL')).toBe('Manual');
    expect(textoDisparo(undefined)).toBe('—');
  });
});

describe('conLog', () => {
  // Con un solo workspace Fabric publica las tablas de uno solo de los dos conectores.
  const conConectores = (dev: () => unknown, prod: () => unknown) =>
    vi.mocked(getRayfinClient).mockReturnValue({
      connectors: {
        logdev: { TIntLogEventos: { nombre: dev } },
        logprod: { TIntLogEventosProd: { nombre: prod } },
      },
    } as never);
  const consulta = (t: unknown) =>
    Promise.resolve((t as { TIntLogEventos: { nombre: () => unknown } }).TIntLogEventos.nombre());

  it('si faltan las tablas de DEV usa las del otro conector, y lo recuerda', async () => {
    const dev = vi.fn(() => { throw new Error('GraphQL errors: The field `tIntLogEventos` does not exist on the type `Query`.'); });
    conConectores(dev, () => 'prod');
    expect(await conLog('DEV', consulta)).toBe('prod');
    expect(await conLog('DEV', consulta)).toBe('prod');
    expect(dev).toHaveBeenCalledTimes(1);
  });

  it('otros errores no cambian de conector', async () => {
    conConectores(() => 'dev', () => { throw new Error('Unauthorized'); });
    await expect(conLog('PROD', consulta)).rejects.toThrow('Unauthorized');
  });
});