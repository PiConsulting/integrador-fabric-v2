import { entity, role, uuid, text, date } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';

/**
 * Ambiente del integrador (DEV o PROD) que maneja esta app: el workspace donde está instalado y el service principal
 * con el que corren sus pipelines (multiorigen.md, sección 14). Las funciones buscan los pipelines, lakehouses y
 * environments del integrador por nombre dentro de `workspace_id`.
 * Del service principal se guardan el Key Vault y los NOMBRES de los secretos, nunca los valores; los lee
 * `nb_int_identidad` con la identidad del workspace. Solo lo gestionan los administradores.
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update', 'delete'], {
  policy: (claims) => esAdmin(claims),
})
export class Ambiente {
  @uuid() id!: string;
  /** DEV o PROD; único: una fila por ambiente. */
  @text({ max: 10, unique: true }) ambiente!: string;
  @text({ max: 36, regex: /^[0-9a-fA-F-]{36}$/ }) workspace_id!: string;
  /** Nombre del workspace, solo para mostrar. */
  @text({ optional: true, max: 256 }) nombre_workspace?: string;
  /** Nombre del service principal en Entra ID, solo para mostrar. */
  @text({ optional: true, max: 120 }) nombre_sp?: string;
  @text({ optional: true, max: 200 }) kv_url?: string;
  @text({ optional: true, max: 127 }) secreto_client_id?: string;
  @text({ optional: true, max: 127 }) secreto_client_secret?: string;
  /** Opcional: si está vacío se usa el tenant del workspace. */
  @text({ optional: true, max: 127 }) secreto_tenant?: string;
  /** Última verificación o aplicación de la identidad lanzada desde la app. */
  @text({ optional: true, max: 20 }) ultima_accion?: string;
  @text({ optional: true, max: 36 }) ultimo_job_id?: string;
  /** EN_CURSO, OK o ERROR. */
  @text({ optional: true, max: 20 }) ultimo_estado?: string;
  /** Resumen JSON que devuelve `nb_int_identidad` (o el error). */
  @text({ optional: true, max: 4000 }) ultimo_resultado?: string;
  @text({ optional: true, max: 254 }) ultima_accion_por?: string;
  @date({ optional: true }) ultima_accion_en?: Date;
  /** Object id del service principal según la última acción OK. */
  @text({ optional: true, max: 36 }) sp_object_id?: string;
  @text({ max: 254 }) modificado_por!: string;
  @date() modificado_en!: Date;
}
