import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { CargasContext, type CargaEnCurso } from '@/hooks/cargas';
import { useToast } from '@/hooks/toast';
import { mensajeError } from '@/lib/formato';
import { estadoCarga, jobEnCurso, type EstadoJob } from '@/services/integrador';

const CLAVE_SESION = 'integrador.cargasEnCurso';
const INTERVALO_MS = 20_000;
/** Fallos seguidos al consultar un job antes de dejar de seguirlo. */
const MAX_FALLOS = 5;
/** Una carga registrada hace más que esto ya no se sigue (por ejemplo, la pestaña quedó abierta). */
const MAX_HORAS = 12;

function leerSesion(): Map<string, CargaEnCurso> {
  try {
    const lista = JSON.parse(sessionStorage.getItem(CLAVE_SESION) ?? '[]') as CargaEnCurso[];
    const limite = Date.now() - MAX_HORAS * 3600 * 1000;
    return new Map(lista.filter((c) => c.desde >= limite).map((c) => [c.tablaId.toLowerCase(), c]));
  } catch {
    return new Map();
  }
}

/** Sigue los jobs de Fabric de las cargas lanzadas desde la app y avisa cuando terminan. */
export function CargasProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [enCurso, setEnCurso] = useState(leerSesion);
  const enCursoRef = useRef(enCurso);
  const oyentes = useRef(new Set<(tablaId: string) => void>());
  const fallos = useRef(new Map<string, number>());

  useEffect(() => {
    enCursoRef.current = enCurso;
    sessionStorage.setItem(CLAVE_SESION, JSON.stringify([...enCurso.values()]));
  }, [enCurso]);

  const registrar = useCallback((c: Omit<CargaEnCurso, 'desde'>) => {
    setEnCurso((m) => new Map(m).set(c.tablaId.toLowerCase(), { ...c, desde: Date.now() }));
  }, []);

  const olvidar = useCallback((tablaId: string) => {
    const k = tablaId.toLowerCase();
    setEnCurso((m) => {
      if (!m.has(k)) return m;
      const n = new Map(m);
      n.delete(k);
      return n;
    });
  }, []);

  const alTerminar = useCallback((fn: (tablaId: string) => void) => {
    oyentes.current.add(fn);
    return () => {
      oyentes.current.delete(fn);
    };
  }, []);

  const avisar = useCallback(
    (c: CargaEnCurso, r: EstadoJob) => {
      const quien = `${c.etiqueta} (${c.ambiente})`;
      if (r.estado === 'Completed') {
        toast('verde', `Terminó la carga de ${quien}. El resultado está en el historial.`);
      } else if (r.estado === 'Failed') {
        toast('rojo', `Falló la carga de ${quien}${r.error ? `: ${r.error.slice(0, 300)}` : '.'}`);
      } else if (r.estado === 'Cancelled') {
        toast('amarillo', `Se canceló la carga de ${quien}.`);
      } else {
        toast('amarillo', `La carga de ${quien} terminó con estado ${r.estado}.`);
      }
    },
    [toast],
  );

  const hayCargas = enCurso.size > 0;
  useEffect(() => {
    if (!hayCargas) return;
    let cancelado = false;
    async function consultar() {
      for (const c of [...enCursoRef.current.values()]) {
        try {
          const r = await estadoCarga(c.job, c.ambiente);
          fallos.current.delete(c.job);
          if (cancelado || jobEnCurso(r.estado)) continue;
          olvidar(c.tablaId);
          avisar(c, r);
          oyentes.current.forEach((fn) => fn(c.tablaId));
        } catch (err) {
          if (cancelado) continue;
          const n = (fallos.current.get(c.job) ?? 0) + 1;
          fallos.current.set(c.job, n);
          if (n >= MAX_FALLOS) {
            fallos.current.delete(c.job);
            olvidar(c.tablaId);
            toast('amarillo', `No se pudo seguir la carga de ${c.etiqueta}: ${mensajeError(err)} Revisá el historial.`);
          }
        }
      }
    }
    void consultar();
    const intervalo = setInterval(() => void consultar(), INTERVALO_MS);
    return () => {
      cancelado = true;
      clearInterval(intervalo);
    };
  }, [hayCargas, olvidar, avisar, toast]);

  return (
    <CargasContext.Provider value={{ enCurso, registrar, olvidar, alTerminar }}>{children}</CargasContext.Provider>
  );
}
