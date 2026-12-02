import { useEffect, useRef, useState } from 'react';

import { Boton } from '@/components/ui';
import { fmtFecha } from '@/lib/formato';

type Estado = 'listo' | 'actualizando' | 'actualizado' | 'error';

/**
 * Botón "Actualizar" con feedback: spinner mientras recarga y "Actualizado" (con la hora en el tooltip) al terminar.
 * Si `onActualizar` devuelve false o falla, muestra "Falló". Ancho fijo para que el botón no salte entre estados.
 */
export function BotonActualizar({ onActualizar }: { onActualizar: () => Promise<unknown> }) {
  const [estado, setEstado] = useState<Estado>('listo');
  const [ultima, setUltima] = useState<Date | null>(null);
  const temporizador = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(temporizador.current), []);

  async function actualizar() {
    window.clearTimeout(temporizador.current);
    setEstado('actualizando');
    try {
      const resultado = await onActualizar();
      if (resultado === false) throw new Error('No se pudo actualizar');
      setUltima(new Date());
      setEstado('actualizado');
    } catch {
      setEstado('error');
    }
    temporizador.current = window.setTimeout(() => setEstado('listo'), 2500);
  }

  return (
    <Boton
      className="inline-flex w-36 items-center justify-center gap-1.5"
      disabled={estado === 'actualizando'}
      onClick={() => void actualizar()}
      title={ultima ? `Última actualización: ${fmtFecha(ultima)}` : undefined}
    >
      {estado === 'actualizando' && (
        <svg className="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
          <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        </svg>
      )}
      {estado === 'actualizado' && <span className="text-emerald-600">✓</span>}
      {estado === 'error' && <span className="text-red-600">!</span>}
      {estado === 'actualizando'
        ? 'Actualizando…'
        : estado === 'actualizado'
          ? 'Actualizado'
          : estado === 'error'
            ? 'Falló'
            : 'Actualizar'}
    </Boton>
  );
}
