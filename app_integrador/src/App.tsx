import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';

import { AuthPage } from '@/components/AuthPage';
import { Layout } from '@/components/Layout';
import { useAuth } from '@/hooks/AuthContext';
import { useEsAdmin } from '@/hooks/useEsAdmin';
import { AmbientesPage } from '@/pages/AmbientesPage';
import { ConexionesPage } from '@/pages/ConexionesPage';
import { MonitoreoPage } from '@/pages/MonitoreoPage';
import { OrigenesPage } from '@/pages/OrigenesPage';
import { TablaDetallePage } from '@/pages/TablaDetallePage';
import { TablaFormPage } from '@/pages/TablaFormPage';
import { TablasPage } from '@/pages/TablasPage';

/** The route a visitor asked for before being sent to sign in. */
interface AuthRedirectState {
  from?: string;
}

/**
 * Resolves where to send a visitor after they sign in.
 *
 * Only same-origin application paths are accepted, so a crafted value cannot
 * send the visitor off-site, and the sign-in route itself is rejected so
 * sign-in cannot loop.
 */
function resolveReturnPath(state: unknown): string {
  const from = (state as AuthRedirectState | null)?.from;

  if (typeof from !== 'string' || !from.startsWith('/')) return '/';
  if (from.startsWith('//') || from.startsWith('/\\')) return '/';
  if (
    from === '/auth' ||
    from.startsWith('/auth/') ||
    from.startsWith('/auth?')
  ) {
    return '/';
  }

  return from;
}

function AuthGuard({
  children,
  requireAuth,
}: {
  children: React.ReactNode;
  requireAuth: boolean;
}) {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-gray-500">Cargando…</div>
      </div>
    );
  }

  if (requireAuth && !isAuthenticated) {
    const redirectState: AuthRedirectState = {
      from: `${location.pathname}${location.search}`,
    };
    return <Navigate to="/auth" replace state={redirectState} />;
  }

  if (!requireAuth && isAuthenticated) {
    return <Navigate to={resolveReturnPath(location.state)} replace />;
  }

  return <>{children}</>;
}

function SoloAdmin({ children }: { children: React.ReactNode }) {
  return useEsAdmin() ? <>{children}</> : <Navigate to="/tablas" replace />;
}

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/auth"
          element={
            <AuthGuard requireAuth={false}>
              <AuthPage />
            </AuthGuard>
          }
        />
        <Route
          element={
            <AuthGuard requireAuth={true}>
              <Layout />
            </AuthGuard>
          }
        >
          <Route path="/" element={<Navigate to="/tablas" replace />} />
          <Route path="/tablas" element={<TablasPage />} />
          <Route path="/tablas/nueva" element={<TablaFormPage />} />
          <Route path="/tablas/:id" element={<TablaDetallePage />} />
          <Route path="/tablas/:id/editar" element={<TablaFormPage />} />
          <Route path="/monitoreo" element={<SoloAdmin><MonitoreoPage /></SoloAdmin>} />
          <Route path="/conexiones" element={<SoloAdmin><ConexionesPage /></SoloAdmin>} />
          <Route path="/origenes" element={<SoloAdmin><OrigenesPage /></SoloAdmin>} />
          <Route path="/ambientes" element={<SoloAdmin><AmbientesPage /></SoloAdmin>} />
          <Route path="/identidad" element={<Navigate to="/ambientes" replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
