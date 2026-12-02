import { entity, role, uuid, text, boolean, date } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';

/**
 * Habilitación de una tabla en PROD. Existir con `activo = true` es lo que el
 * integrador de PROD usa para procesarla. Solo la gestionan los administradores.
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update', 'delete'], {
  policy: (claims) => esAdmin(claims),
})
export class HabilitacionProd {
  @uuid() id!: string;
  /** Id de `TablaIngesta`; único: una habilitación por tabla. */
  @text({ max: 36, unique: true }) tabla_id!: string;
  @boolean() activo!: boolean;
  @text({ max: 254 }) habilitado_por!: string;
  @date() habilitado_en!: Date;
  @text({ optional: true, max: 500 }) comentario?: string;
}
