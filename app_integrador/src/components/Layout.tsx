import { NavLink, Outlet } from 'react-router-dom';

import { CargasProvider } from '@/components/CargasEnCurso';
import { LogoMarca } from '@/components/Marca';
import { ToastProvider } from '@/components/Toasts';
import { useAuth } from '@/hooks/AuthContext';
import { useEsAdmin } from '@/hooks/useEsAdmin';
import { MARCA } from '@/marca.generated';

export function Layout() {
  const { user, signOut } = useAuth();
  const esAdmin = useEsAdmin();

  const enlace = ({ isActive }: { isActive: boolean }) =>
    `relative whitespace-nowrap px-3 py-3 text-sm font-semibold transition-colors ${
      isActive
        ? 'text-brand-600 after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-brand-600'
        : 'text-ink hover:text-brand-600'
    }`;

  return (
    <ToastProvider>
      <CargasProvider>
        <div className="min-h-screen bg-gray-50">
          <header className="border-b border-gray-200 bg-white">
            <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-6 pt-3">
              <div className="flex min-w-0 items-center gap-3">
                <LogoMarca className="h-9 shrink-0" />
                <span className="whitespace-nowrap border-l border-gray-200 pl-3 text-sm font-semibold uppercase tracking-wider text-ink">
                  Integrador
                </span>
              </div>
              <div className="flex min-w-0 items-center gap-3 text-sm text-ink">
                {esAdmin && (
                  <span className="whitespace-nowrap rounded-full bg-accent-50 px-2.5 py-0.5 text-xs font-semibold text-accent-700 ring-1 ring-inset ring-accent-400/60">
                    Administrador
                  </span>
                )}
                <span className="hidden truncate md:inline" title={user?.email}>{user?.email}</span>
                <button
                  onClick={() => void signOut()}
                  title={user?.email}
                  className="whitespace-nowrap font-semibold text-gray-400 hover:text-brand-600"
                >
                  Salir
                </button>
              </div>
            </div>
            <nav className="mx-auto flex max-w-7xl overflow-x-auto px-3">
              <NavLink to="/tablas" end className={enlace}>Tablas</NavLink>
              <NavLink to="/tablas/nueva" className={enlace}>Nueva tabla</NavLink>
              {esAdmin && <NavLink to="/monitoreo" className={enlace}>Monitoreo</NavLink>}
              {esAdmin && <NavLink to="/conexiones" className={enlace}>Conexiones</NavLink>}
              {esAdmin && <NavLink to="/origenes" className={enlace}>Orígenes</NavLink>}
              {esAdmin && <NavLink to="/ambientes" className={enlace}>Ambientes</NavLink>}
            </nav>
            {/* Franja de marca: color primario con un detalle del color de acento. */}
            <div className="flex h-1">
              <div className="flex-1 bg-brand-600" />
              <div className="w-16 bg-accent-400" />
            </div>
          </header>
          <main className="mx-auto max-w-7xl px-6 py-8">
            <Outlet />
          </main>
          <footer className="mx-auto max-w-7xl px-6 pb-8 text-xs text-gray-400">
            {MARCA.nombre === 'Integrador' ? 'Pipeline integrador' : `${MARCA.nombre} · Pipeline integrador`}
          </footer>
        </div>
      </CargasProvider>
    </ToastProvider>
  );
}
