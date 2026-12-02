import { useEffect, useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Boton } from '@/components/ui';

/** Ventana de confirmación. Se cierra con Esc o con un clic afuera (salvo mientras `ocupado`). */
export function Confirmacion({
  titulo,
  children,
  textoConfirmar = 'Confirmar',
  textoCancelar = 'Cancelar',
  variante = 'primario',
  ocupado = false,
  deshabilitado = false,
  onConfirmar,
  onCancelar,
}: {
  titulo: string;
  children: ReactNode;
  textoConfirmar?: string;
  textoCancelar?: string;
  variante?: 'primario' | 'peligro';
  ocupado?: boolean;
  deshabilitado?: boolean;
  onConfirmar: () => void;
  onCancelar: () => void;
}) {
  const idTitulo = useId();

  useEffect(() => {
    const alPresionar = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !ocupado) onCancelar();
    };
    window.addEventListener('keydown', alPresionar);
    return () => window.removeEventListener('keydown', alPresionar);
  }, [ocupado, onCancelar]);

  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-gray-900/40 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !ocupado) onCancelar();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={idTitulo} className="w-full max-w-lg rounded-xl bg-white shadow-xl">
        <h2 id={idTitulo} className="border-b border-gray-100 px-5 py-3 text-base font-bold text-ink">
          {titulo}
        </h2>
        <div className="space-y-3 px-5 py-4 text-sm text-gray-700">{children}</div>
        <div className="flex justify-end gap-2 border-t border-gray-100 px-5 py-3">
          <Boton autoFocus disabled={ocupado} onClick={onCancelar}>
            {textoCancelar}
          </Boton>
          <Boton variante={variante} disabled={ocupado || deshabilitado} onClick={onConfirmar}>
            {ocupado ? 'Procesando…' : textoConfirmar}
          </Boton>
        </div>
      </div>
    </div>,
    document.body,
  );
}
