import { entity, role, uuid, text, set, boolean } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';
import { AMBIENTES, type Ambiente } from './dominios.js';

/**
 * Horario de ejecución automática de una tabla (hora de Argentina).
 * Solo existe en PROD: en DEV las cargas son manuales ("Cargar en DEV").
 * Los gestionan los administradores; cada cambio actualiza la programación del orquestador de PROD.
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update'], {
  policy: (claims, item) => esAdmin(claims).and(item.ambiente.eq('PROD')),
})
// Borrar: cualquier ambiente (al dar de baja una tabla se borran también horarios de prueba en DEV).
@role('authenticated', 'delete', {
  policy: (claims) => esAdmin(claims),
})
export class Horario {
  @uuid() id!: string;
  /** `tabla_id|ambiente|hora_minuto`; reemplaza la unicidad compuesta. */
  @text({ max: 60, unique: true }) clave!: string;
  @text({ max: 36 }) tabla_id!: string;
  @set(...AMBIENTES) ambiente!: Ambiente;
  @text({ max: 5, regex: /^([01]\d|2[0-3]):[0-5]\d$/ }) hora_minuto!: string;
  @boolean() activo!: boolean;
  @text({ max: 128 }) owner_id!: string;
}
