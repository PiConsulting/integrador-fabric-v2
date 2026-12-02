import { entity, role, uuid, text, boolean, date } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';

/**
 * Registro de orígenes aprobados (estándar de nomenclatura: registro de abreviaturas).
 * La abreviatura es el esquema de la tabla en Bronze y Silver: lh_bronze.<abreviatura>, lh_silver.<abreviatura>.
 * Solo la gestionan los administradores.
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update', 'delete'], {
  policy: (claims) => esAdmin(claims),
})
export class SistemaOrigen {
  @uuid() id!: string;
  /** snake_case, por ejemplo `dom` o `api_tickets`. No se puede cambiar una vez usada. */
  @text({ min: 1, max: 40, unique: true, regex: /^[a-z][a-z0-9_]*$/ }) abreviatura!: string;
  /** Sistema fuente, por ejemplo `ERP` o `CRM`. */
  @text({ min: 1, max: 120 }) nombre!: string;
  @text({ optional: true, max: 500 }) descripcion?: string;
  @boolean() activo!: boolean;
  @text({ max: 254 }) creado_por!: string;
  @date() creado_en!: Date;
  @text({ max: 254 }) modificado_por!: string;
  @date() modificado_en!: Date;
}
