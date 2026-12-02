import type { ReactNode } from 'react';

const TONOS = {
  verde: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  rojo: 'bg-red-50 text-red-700 ring-red-600/20',
  amarillo: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  azul: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  gris: 'bg-gray-100 text-gray-600 ring-gray-500/20',
} as const;

export type Tono = keyof typeof TONOS;

export function Badge({ tono, children }: { tono: Tono; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONOS[tono]}`}>
      {children}
    </span>
  );
}

export function EstadoBadge({ estado }: { estado?: string | null }) {
  if (estado === 'OK') return <Badge tono="verde">OK</Badge>;
  if (estado === 'ERROR') return <Badge tono="rojo">Error</Badge>;
  if (estado === 'EN_CURSO') return <Badge tono="azul">En curso</Badge>;
  return <Badge tono="gris">Sin corridas</Badge>;
}

export function Card({ titulo, acciones, children }: { titulo?: string; acciones?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-gray-200 bg-white shadow-sm">
      {(titulo || acciones) && (
        <header className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
          {titulo && (
            <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
              <span className="flex h-3.5 w-1 flex-col overflow-hidden rounded-full">
                <span className="flex-1 bg-brand-600" />
                <span className="h-1 bg-accent-400" />
              </span>
              {titulo}
            </h2>
          )}
          {acciones}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

type VarianteBoton = 'primario' | 'secundario' | 'peligro';
const VARIANTES: Record<VarianteBoton, string> = {
  primario: 'bg-ink text-white hover:bg-ink/90',
  secundario: 'bg-white text-gray-700 ring-1 ring-inset ring-gray-300 hover:bg-gray-50',
  peligro: 'bg-white text-red-700 ring-1 ring-inset ring-red-300 hover:bg-red-50',
};

export function Boton({
  variante = 'secundario',
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variante?: VarianteBoton }) {
  return (
    <button
      type="button"
      {...props}
      className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-semibold shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTES[variante]} ${className}`}
    />
  );
}

export function Campo({
  etiqueta,
  ayuda,
  error,
  children,
}: {
  etiqueta: string;
  ayuda?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-gray-700">{etiqueta}</span>
      <div className="mt-1">{children}</div>
      {error ? (
        <p className="mt-1 text-xs text-red-600">{error}</p>
      ) : (
        ayuda && <p className="mt-1 text-xs text-gray-500">{ayuda}</p>
      )}
    </label>
  );
}

/** Campo que ocupa todo el ancho de su contenedor (formularios). */
export const claseInput =
  'block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-ink shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-gray-50 disabled:text-gray-500';

/**
 * Campo con ancho propio: sumarle el ancho (`w-64`, `w-20`, `flex-1`…). No usar `claseInput` con un `w-*`:
 * su `w-full` gana y el campo ocupa toda la fila.
 */
export const claseInputSinAncho =
  'block rounded-lg border border-gray-300 px-3 py-2 text-sm text-ink shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-gray-50 disabled:text-gray-500';

export function Aviso({ tono = 'rojo', children }: { tono?: 'rojo' | 'verde' | 'amarillo'; children: ReactNode }) {
  const c = {
    rojo: 'border-red-200 bg-red-50 text-red-800',
    verde: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    amarillo: 'border-amber-200 bg-amber-50 text-amber-900',
  }[tono];
  return <div className={`rounded-lg border px-4 py-3 text-sm ${c}`}>{children}</div>;
}

export function Cargando() {
  return <p className="py-8 text-center text-sm text-gray-400">Cargando…</p>;
}
