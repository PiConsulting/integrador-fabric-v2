import type { ClaimsDsl, PolicyExpression } from '@microsoft/rayfin-core';

import { ADMIN_EMAILS_INSTALACION } from './admins.config.js';

/**
 * Administradores de la app. Las reglas de permiso solo pueden comparar claims contra valores fijos, así que la
 * lista se compila: viene de INT_ADMIN_EMAILS en el .env de la instalación (scripts/configurar-instalacion.mjs) y
 * cambiarla requiere volver a desplegar. Los emails van en minúscula, tal como llegan en el claim `email`.
 */
export const ADMIN_EMAILS: readonly string[] = ADMIN_EMAILS_INSTALACION;

export function esAdmin(claims: ClaimsDsl): PolicyExpression {
  const [primero, ...resto] = ADMIN_EMAILS;
  return resto.reduce<PolicyExpression>(
    (expr, email) => expr.or(claims.email.eq(email)),
    claims.email.eq(primero),
  );
}

export function esEmailAdmin(email: string | null | undefined): boolean {
  return !!email && (ADMIN_EMAILS as readonly string[]).includes(email.toLowerCase());
}
