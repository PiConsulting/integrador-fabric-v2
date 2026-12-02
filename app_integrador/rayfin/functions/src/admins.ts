import { ADMIN_EMAILS_INSTALACION } from './admins.config.js';

/**
 * Administradores de la instalación, la misma lista que `rayfin/data/admins.ts`: las dos se generan desde
 * INT_ADMIN_EMAILS con scripts/configurar-instalacion.mjs (las funciones se empaquetan aparte del modelo de datos).
 */
export const ADMIN_EMAILS_FUNCIONES: readonly string[] = ADMIN_EMAILS_INSTALACION;
