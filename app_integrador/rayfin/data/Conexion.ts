import { entity, role, uuid, text, set, boolean, date } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';
import { AMBIENTES, TIPOS_ORIGEN, type Ambiente, type TipoOrigen } from './dominios.js';

/**
 * Conexión de Fabric por ambiente. El mismo `nombre_conexion` tiene un
 * `id_conexion_fabric` distinto en DEV y en PROD. Solo la gestionan los administradores.
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update', 'delete'], {
  policy: (claims) => esAdmin(claims),
})
export class Conexion {
  @uuid() id!: string;
  /** `nombre_conexion|ambiente`; garantiza una sola fila por nombre y ambiente. */
  @text({ max: 120, unique: true }) clave!: string;
  @text({ min: 1, max: 100 }) nombre_conexion!: string;
  @set(...AMBIENTES) ambiente!: Ambiente;
  /** Id de la conexión de Fabric. Vacío en los orígenes que se leen con notebook (`TIPOS_ORIGEN_KEY_VAULT`). */
  @text({ optional: true, max: 36, regex: /^[0-9a-fA-F-]{36}$/ }) id_conexion_fabric?: string;
  @set(...TIPOS_ORIGEN) tipo_origen!: TipoOrigen;
  /**
   * Orígenes leídos con notebook: Key Vault y NOMBRES de los secretos del service principal
   * (nunca los valores). La notebook los lee con notebookutils.credentials.getSecret.
   */
  @text({ optional: true, max: 200 }) kv_url?: string;
  @text({ optional: true, max: 127 }) secreto_client_id?: string;
  @text({ optional: true, max: 127 }) secreto_client_secret?: string;
  @text({ optional: true, max: 127 }) secreto_tenant?: string;
  @text({ optional: true, max: 500 }) descripcion?: string;
  @boolean() activo!: boolean;
  @text({ max: 254 }) creado_por!: string;
  @date() creado_en!: Date;
  @text({ max: 254 }) modificado_por!: string;
  @date() modificado_en!: Date;
}
