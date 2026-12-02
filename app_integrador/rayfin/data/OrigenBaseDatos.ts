import { entity, role, uuid, text, boolean } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';

/**
 * Extensión de `TablaIngesta` para orígenes de base de datos (SQL Server, PostgreSQL, SAP Hana).
 * Relación 1:1 por `tabla_id`.
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update'], {
  policy: (claims, item) => esAdmin(claims).or(claims.sub.eq(item.owner_id)),
})
@role('authenticated', 'delete', {
  policy: (claims) => esAdmin(claims),
})
export class OrigenBaseDatos {
  @uuid() id!: string;
  @text({ max: 36, unique: true }) tabla_id!: string;
  @text({ min: 1, max: 128 }) base!: string;
  @text({ min: 1, max: 128 }) esquema!: string;
  @text({ min: 1, max: 128 }) tabla!: string;
  /** WHERE adicional fijo, en términos del origen (por ejemplo, `Empresa = 'AR'`). */
  @text({ optional: true, max: 2000 }) filtro_origen?: string;
  /** Solo SQL Server. */
  @boolean() usar_nolock!: boolean;
  @text({ max: 128 }) owner_id!: string;
}
