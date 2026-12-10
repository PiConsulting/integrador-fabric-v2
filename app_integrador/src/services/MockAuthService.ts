import type { Auth } from '@microsoft/rayfin-auth';
import { AuthError } from '@microsoft/rayfin-client';

import { type AuthUser, type IAuthService, toAuthUser } from './IAuthService';

// Local-dev account. The bundled local backend ships without Fabric/Entra, so
// this auth service signs in with a local-only account. Its password is never
// hardcoded: it comes from VITE_LOCAL_DEV_PASSWORD (.env.local, not versioned)
// or is generated once per browser and kept in localStorage. It only ever
// reaches a developer's local machine — never use it in production.
const MOCK_EMAIL = 'dev@contoso.com';
const CLAVE_PASSWORD = 'integrador-local-dev-password';

function mockPassword(): string {
  const deEntorno = import.meta.env.VITE_LOCAL_DEV_PASSWORD as string | undefined;
  if (deEntorno) return deEntorno;
  let guardada = localStorage.getItem(CLAVE_PASSWORD);
  if (!guardada) {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    guardada = `Ld!${btoa(String.fromCharCode(...bytes))}`;
    localStorage.setItem(CLAVE_PASSWORD, guardada);
  }
  return guardada;
}

/**
 * Local-development auth service. Used when the API URL targets localhost.
 *
 * Signs into the bundled local backend with a fixed email/password — no
 * Fabric/Entra wiring required. If the dev account does not exist yet on
 * the local backend, it is created on first sign-in.
 */
export class MockAuthService implements IAuthService {
  readonly fabricAuthEnabled = false;

  constructor(private readonly client: { readonly auth: Auth }) {}

  async signIn(): Promise<AuthUser> {
    const auth = this.client.auth;
    const password = mockPassword();

    // Try sign-in. If the credentials are rejected (also how the backend
    // reports "user does not exist") create the account and retry. Other
    // errors (network, server, …) propagate unchanged.
    try {
      await auth.signIn({ email: MOCK_EMAIL, password });
    } catch (err) {
      if (!(err instanceof AuthError) || err.code !== 'INVALID_GRANT') {
        throw err;
      }
      try {
        await auth.signUp({ email: MOCK_EMAIL, password });
      } catch (alta) {
        throw new Error(
          `The local account ${MOCK_EMAIL} exists with another password. Set VITE_LOCAL_DEV_PASSWORD in .env.local or reset the local backend data.`,
          { cause: alta },
        );
      }
      await auth.signIn({ email: MOCK_EMAIL, password });
    }

    const session = auth.getSession();
    if (!session.isAuthenticated || !session.user) {
      throw new Error('Local mock sign-in failed to establish a session.');
    }
    return toAuthUser(session.user);
  }

  async signOut(): Promise<void> {
    await this.client.auth.signOut();
  }

  async getCurrentUser(): Promise<AuthUser | null> {
    const session = this.client.auth.getSession();
    if (!session.isAuthenticated || !session.user) return null;
    return toAuthUser(session.user);
  }

  async initEmbeddedAuth(): Promise<AuthUser | null> {
    // Embedded Fabric flow is not used in local-dev mode.
    return null;
  }
}
