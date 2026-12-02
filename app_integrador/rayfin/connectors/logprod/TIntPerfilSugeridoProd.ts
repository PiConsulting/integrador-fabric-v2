import { entity, date, decimal, int, role, text } from '@microsoft/rayfin-core';
import { Source } from '@microsoft/rayfin-connectors';

// Perfil de cómputo sugerido por tabla (lo recalcula nb_int_metricas_spark). Solo lectura, sin clave.
@role('authenticated', ['read'])
@entity()
export class TIntPerfilSugeridoProd extends Source({ schema: 'dbo', table: 't_int_perfil_sugerido', primaryKey: [] }) {
  @text({ column: 'id_tabla', max: 8000 }) idTabla!: string;
  @text({ optional: true, column: 'perfil_actual', max: 8000 }) perfilActual?: string;
  @text({ optional: true, column: 'perfil_sugerido', max: 8000 }) perfilSugerido?: string;
  /** SUBIR, BAJAR, MANTENER, REVISAR o SIN_DATOS. */
  @text({ optional: true, max: 8000 }) accion?: string;
  @text({ optional: true, max: 8000 }) motivo?: string;
  @int({ optional: true, column: 'corridas_evaluadas' }) corridasEvaluadas?: number;
  @decimal({ optional: true, column: 'mem_pico_pct_max', precision: 18, scale: 1 }) memPicoPctMax?: number;
  @decimal({ optional: true, column: 'spill_disco_mb_total', precision: 18, scale: 1 }) spillDiscoMbTotal?: number;
  @date({ optional: true, column: 'ultima_corrida' }) ultimaCorrida?: Date;
  @date({ optional: true, column: 'actualizado_en' }) actualizadoEn?: Date;
}
