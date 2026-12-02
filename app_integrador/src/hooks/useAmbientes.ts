import { useEffect, useState } from 'react';

import { listarAmbientes } from '@/services/integrador';

import type { Ambiente } from '../../rayfin/data/dominios';

export interface AmbientesApp {
  /** Hay un ambiente DEV configurado. Sin DEV (instalación en un solo workspace) la app trabaja sobre PROD. */
  conDev: boolean;
  /** Ambiente donde se crean y prueban las tablas: DEV si está configurado; si no, PROD. */
  base: Ambiente;
  /** Ambientes cuyo log se muestra: los configurados en la página Ambientes (como mínimo, `base`). */
  configurados: Ambiente[];
}

/** Comportamiento histórico (DEV), mientras no se leyeron los ambientes o si falla la lectura. */
const POR_DEFECTO: AmbientesApp = { conDev: true, base: 'DEV', configurados: ['DEV'] };

export function resolverAmbientes(ambientes: string[]): AmbientesApp {
  const conDev = ambientes.includes('DEV');
  const conProd = ambientes.includes('PROD');
  if (conDev) return { conDev, base: 'DEV', configurados: conProd ? ['DEV', 'PROD'] : ['DEV'] };
  return { conDev, base: 'PROD', configurados: ['PROD'] };
}

let cache: Promise<AmbientesApp> | null = null;
/** Último valor leído: evita mostrar lo de DEV un instante al cambiar de página. */
let ultimo: AmbientesApp | null = null;
const suscriptores = new Set<(a: AmbientesApp) => void>();

/** Ambientes configurados (se leen una vez por sesión). Para usar dentro de funciones que cargan datos. */
export function leerAmbientes(): Promise<AmbientesApp> {
  cache ??= listarAmbientes()
    .then((filas) => (ultimo = resolverAmbientes(filas.map((f) => f.ambiente))))
    .catch(() => {
      cache = null;
      return POR_DEFECTO;
    });
  return cache;
}

/** Volver a leer los ambientes (después de guardarlos en la página Ambientes). */
export function invalidarAmbientes(): void {
  cache = null;
  void leerAmbientes().then((a) => suscriptores.forEach((fn) => fn(a)));
}

/** Ambientes configurados en la app, para mostrar u ocultar lo propio de DEV. */
export function useAmbientes(): AmbientesApp {
  const [valor, setValor] = useState<AmbientesApp>(ultimo ?? POR_DEFECTO);
  useEffect(() => {
    let vivo = true;
    const fn = (a: AmbientesApp) => vivo && setValor(a);
    suscriptores.add(fn);
    void leerAmbientes().then(fn);
    return () => {
      vivo = false;
      suscriptores.delete(fn);
    };
  }, []);
  return valor;
}
