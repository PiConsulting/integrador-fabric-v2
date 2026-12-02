import { useState } from 'react';

import { LogoMarca } from '@/components/Marca';
import { useAuth } from '@/hooks/AuthContext';

const msLogo = (
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 21 21" className="mr-2">
    <rect x="1" y="1" width="9" height="9" fill="#f25022" />
    <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
    <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
    <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
  </svg>
);

export function AuthPage() {
  const { signIn, fabricAuthEnabled, error: authError } = useAuth();
  // Se inicializa con el error del contexto para mostrar también los errores del login automático.
  const [error, setError] = useState<string | null>(authError);
  const [isLoading, setIsLoading] = useState(false);

  const handleSignIn = async () => {
    setError(null);
    setIsLoading(true);
    try {
      await signIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setIsLoading(false);
    }
  };

  const buttonLabel = isLoading
    ? fabricAuthEnabled
      ? 'Abriendo Fabric…'
      : 'Ingresando…'
    : 'Ingresar con Microsoft';

  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-white">
      <div className="pointer-events-none absolute -right-40 -top-40 h-[28rem] w-[28rem] rounded-full bg-brand-50" />
      <div className="pointer-events-none absolute -bottom-48 -left-32 h-[32rem] w-[32rem] rounded-full bg-accent-50" />

      <div className="relative flex flex-1 items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <div className="rounded-3xl border border-gray-100 bg-white p-8 shadow-xl">
            <div className="mb-8 text-center">
              <LogoMarca className="mx-auto h-16 justify-center text-2xl" />
              <h1 className="mt-6 text-lg font-bold text-ink">Pipeline integrador</h1>
              <p className="mt-1 text-sm text-gray-500">Alta de tablas y monitoreo de cargas.</p>
            </div>

            <button
              type="button"
              onClick={handleSignIn}
              disabled={isLoading}
              className="flex w-full items-center justify-center rounded-xl bg-brand-600 px-4 py-3 text-sm font-semibold text-white shadow-md shadow-brand-600/25 transition-all hover:bg-brand-700 disabled:opacity-50 disabled:shadow-none"
            >
              {msLogo}
              {buttonLabel}
            </button>

            {error && <p className="mt-3 text-center text-sm text-red-700">{error}</p>}
          </div>
          <div className="mx-auto mt-6 flex h-1 w-24 overflow-hidden rounded-full">
            <div className="flex-1 bg-brand-600" />
            <div className="w-6 bg-accent-400" />
          </div>
        </div>
      </div>
    </div>
  );
}
