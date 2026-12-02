import { describe, expect, it } from 'vitest';

import { horasProgramadas } from '../../rayfin/functions/src/programacion';

const hab = [
  { tabla_id: 'T1', activo: true },
  { tabla_id: 't2', activo: 'true' },
  { tabla_id: 't3', activo: false },
];

describe('horasProgramadas', () => {
  it('toma solo horarios PROD activos de tablas habilitadas, sin repetir y ordenados', () => {
    const horarios = [
      { tabla_id: 't1', ambiente: 'PROD', hora_minuto: '09:00', activo: true },
      { tabla_id: 't2', ambiente: 'PROD', hora_minuto: '07:30', activo: 'true' },
      { tabla_id: 't2', ambiente: 'PROD', hora_minuto: '09:00', activo: true },
      { tabla_id: 't3', ambiente: 'PROD', hora_minuto: '11:00', activo: true },
      { tabla_id: 't1', ambiente: 'DEV', hora_minuto: '12:00', activo: true },
      { tabla_id: 't1', ambiente: 'PROD', hora_minuto: '13:00', activo: false },
      { tabla_id: 't9', ambiente: 'PROD', hora_minuto: '14:00', activo: true },
    ];
    expect(horasProgramadas(horarios, hab)).toEqual(['07:30', '09:00']);
  });

  it('devuelve vacío si no hay nada que programar', () => {
    expect(horasProgramadas([], hab)).toEqual([]);
  });

  it('rechaza más de 100 horarios distintos', () => {
    const muchos = Array.from({ length: 101 }, (_, i) => ({
      tabla_id: 't1',
      ambiente: 'PROD',
      hora_minuto: `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
      activo: true,
    }));
    expect(() => horasProgramadas(muchos, hab)).toThrow(/100/);
  });
});

