import { entity, role, uuid, text, set, boolean, date, int } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';
import {
  PERFILES_COMPUTO,
  TIPOS_CARGA,
  TIPOS_INCREMENTAL,
  TIPOS_ORIGEN,
  type PerfilComputo,
  type TipoCarga,
  type TipoIncremental,
  type TipoOrigen,
} from './dominios.js';

/**
 * Parte común de una tabla a ingestar, sin importar el tipo de origen.
 * Lo propio de cada origen vive en su extensión (por ahora `OrigenBaseDatos`).
 * La crea un desarrollador y queda activa en DEV; PROD se habilita en `HabilitacionProd`.
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update'], {
  policy: (claims, item) => esAdmin(claims).or(claims.sub.eq(item.owner_id)),
})
@role('authenticated', 'delete', {
  policy: (claims) => esAdmin(claims),
})
export class TablaIngesta {
  @uuid() id!: string;
  /** `origen|nombre`: el destino (lh_*.<origen>.<nombre>) es único. */
  @text({ max: 520, unique: true }) clave!: string;
  /** Nombre de la tabla en Bronze y, por defecto, en Silver (snake_case). Por defecto, el de la tabla del origen. */
  @text({ min: 1, max: 128 }) nombre!: string;
  /** Agrupador de tablas (filtros y nombre del proceso en el log). No define el esquema. */
  @text({ min: 1, max: 100 }) proyecto!: string;
  /**
   * Abreviatura del registro de orígenes (`SistemaOrigen`): esquema en Bronze y Silver.
   * Opcional en la base para no romper filas anteriores; la app y el integrador la exigen.
   */
  @text({ optional: true, max: 40 }) origen?: string;
  /** Informativo (heredado del integrador anterior); ya no forma parte del nombre de la tabla. */
  @text({ optional: true, max: 100 }) unidad_aplicativa?: string;
  @text({ optional: true, max: 128 }) nombre_destino?: string;
  @set(...TIPOS_ORIGEN) tipo_origen!: TipoOrigen;
  @text({ min: 1, max: 100 }) conector!: string;
  @set(...TIPOS_CARGA) tipo_carga!: TipoCarga;
  @text({ optional: true, max: 1000 }) campos_claves?: string;
  /** Solo merge: si una clave llega repetida con valores distintos, se conserva la fila con el mayor valor de esta columna. */
  @text({ optional: true, max: 128 }) columna_desempate?: string;
  @text({ optional: true, max: 2000 }) filtro_destino?: string;
  /**
   * Solo carga full: % minimo de filas, respecto de lo que hay en Silver, que debe traer una carga para reemplazar
   * Silver (control de caida de volumen). Vacio = 50; 0 = sin control.
   */
  @int({ optional: true, min: 0, max: 100 }) umbral_caida_volumen?: number;
  /** Carga incremental: si se indica, el integrador trae solo lo nuevo desde la última carga OK. */
  @text({ optional: true, max: 128 }) columna_incremental?: string;
  @set({ optional: true }, ...TIPOS_INCREMENTAL) tipo_incremental?: TipoIncremental;
  /** Margen que se vuelve a leer: minutos si es fecha, unidades si es número. */
  @int({ optional: true, min: 0 }) solape?: number;
  @set(...PERFILES_COMPUTO) perfil_computo!: PerfilComputo;
  @boolean() activo_dev!: boolean;
  /** `claims.sub` de quien la dio de alta. */
  @text({ max: 128 }) owner_id!: string;
  @text({ max: 254 }) creado_por!: string;
  @date() creado_en!: Date;
  @text({ max: 254 }) modificado_por!: string;
  @date() modificado_en!: Date;
}
