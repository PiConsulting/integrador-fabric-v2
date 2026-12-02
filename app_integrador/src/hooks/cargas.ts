import { createContext, useCallback, useContext, useEffect, useRef } from 'react';

import type { Ambiente } from '../../rayfin/data/dominios';
import { enCursoEnLog } from '@/lib/listaTablas';
import type { Ejecucion } from '@/services/monitoreo';

/** Carga lanzada desde la app cuyo job de Fabric se sigue hasta que termina. */
export interface CargaEnCurso {
  tablaId: string;
  job: string;
  ambiente: Ambiente;
  /** Nombre de la tabla para los avisos. */
  etiqueta: string;
  desde: number;
}

export interface CargasContexto {
  /** Clave: id de la tabla en minúsculas. */
  enCurso: Map<string, CargaEnCurso>;
  registrar: (c: Omit<CargaEnCurso, 'desde'>) => void;
  olvidar: (tablaId: string) => void;
  /** Suscribe una función que se llama con el id de la tabla cuando termina su carga. Devuelve la desuscripción. */
  alTerminar: (fn: (tablaId: string) => void) => () => void;
}

export const CargasContext = createContext<CargasContexto>({
  enCurso: new Map(),
  registrar: () => {},
  olvidar: () => {},
  alTerminar: () => () => {},
});

export const useCargas = () => useContext(CargasContext);

/** Devuelve una función que dice si una tabla tiene una carga en curso (lanzada desde la app o según el log). */
export function useEnCurso(): (tablaId: string, ultima?: Ejecucion) => boolean {
  const { enCurso } = useCargas();
  return useCallback(
    (tablaId: string, ultima?: Ejecucion) => enCurso.has(tablaId.toLowerCase()) || enCursoEnLog(ultima, Date.now()),
    [enCurso],
  );
}

/** Llama a `fn` cada vez que termina una carga seguida por la app. */
export function useAlTerminarCarga(fn: (tablaId: string) => void): void {
  const { alTerminar } = useCargas();
  const ref = useRef(fn);
  useEffect(() => {
    ref.current = fn;
  });
  useEffect(() => alTerminar((id) => ref.current(id)), [alTerminar]);
}
