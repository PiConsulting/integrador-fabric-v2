import { esEmailAdmin } from '../../rayfin/data/admins';

import { useAuth } from './AuthContext';

/**
 * Solo para mostrar u ocultar opciones. Los permisos reales los aplican las
 * reglas de las entidades y las funciones en el backend.
 */
export function useEsAdmin(): boolean {
  const { user } = useAuth();
  return esEmailAdmin(user?.email);
}
