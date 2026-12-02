import { useCallback, useRef, useState, type ReactNode } from 'react';

import { ToastContext, type TonoToast } from '@/hooks/toast';

const DURACION_MS = 6000;

const TONOS: Record<TonoToast, string> = {
  verde: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  rojo: 'border-red-200 bg-red-50 text-red-900',
  amarillo: 'border-amber-200 bg-amber-50 text-amber-900',
};

interface Toast {
  id: number;
  tono: TonoToast;
  texto: ReactNode;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const siguiente = useRef(0);

  const cerrar = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const mostrar = useCallback(
    (tono: TonoToast, texto: ReactNode) => {
      const id = ++siguiente.current;
      setToasts((ts) => [...ts, { id, tono, texto }]);
      setTimeout(() => cerrar(id), DURACION_MS);
    },
    [cerrar],
  );

  return (
    <ToastContext.Provider value={mostrar}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tono === 'rojo' ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-start gap-3 rounded-lg border px-4 py-3 text-sm shadow-lg ${TONOS[t.tono]}`}
          >
            <div className="min-w-0 flex-1 break-words">{t.texto}</div>
            <button
              type="button"
              aria-label="Cerrar"
              className="-mr-1 shrink-0 rounded px-1 text-lg leading-none opacity-60 hover:opacity-100"
              onClick={() => cerrar(t.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
