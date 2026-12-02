import { entity, date, int, role, text } from '@microsoft/rayfin-core';
import { Source } from '@microsoft/rayfin-connectors';

// Lakehouse: sin metadata de PK ni FK; se genera como entidad de solo lectura sin clave.
@role('authenticated', ['read'])
@entity()
export class TIntLogEventosProd extends Source({ schema: 'dbo', table: 't_int_log_eventos', primaryKey: [] }) {
  @text({ column: 'id_evento', max: 8000 }) idEvento!: string;
  @text({ column: 'id_ejecucion', max: 8000 }) idEjecucion!: string;
  @text({ optional: true, column: 'id_tabla', max: 8000 }) idTabla?: string;
  @text({ optional: true, column: 'run_id', max: 8000 }) runId?: string;
  @text({ optional: true, column: 'run_id_padre', max: 8000 }) runIdPadre?: string;
  @text({ optional: true, max: 8000 }) proceso?: string;
  @text({ optional: true, max: 8000 }) capa?: string;
  @text({ optional: true, column: 'tipo_evento', max: 8000 }) tipoEvento?: string;
  @text({ optional: true, max: 8000 }) estado?: string;
  @text({ optional: true, column: 'trigger_type', max: 8000 }) triggerType?: string;
  @text({ optional: true, max: 8000 }) ambiente?: string;
  @text({ optional: true, column: 'sistema_origen', max: 8000 }) sistemaOrigen?: string;
  @text({ optional: true, column: 'tabla_origen', max: 8000 }) tablaOrigen?: string;
  @text({ optional: true, column: 'tabla_destino', max: 8000 }) tablaDestino?: string;
  @date({ optional: true, column: 'fecha_proceso' }) fechaProceso?: Date;
  @date({ optional: true, column: 'fecha_inicio' }) fechaInicio?: Date;
  @date({ optional: true, column: 'fecha_fin' }) fechaFin?: Date;
  @int({ optional: true, column: 'registros_leidos' }) registrosLeidos?: number;
  @int({ optional: true, column: 'registros_insertados' }) registrosInsertados?: number;
  @int({ optional: true, column: 'registros_actualizados' }) registrosActualizados?: number;
  @int({ optional: true, column: 'registros_borrados' }) registrosBorrados?: number;
  @int({ optional: true, column: 'registros_escritos' }) registrosEscritos?: number;
  @text({ optional: true, column: 'codigo_error', max: 8000 }) codigoError?: string;
  @text({ optional: true, column: 'mensaje_error', max: 8000 }) mensajeError?: string;
  @text({ optional: true, max: 8000 }) detalle?: string;
  @date({ optional: true, column: 'registrado_en' }) registradoEn?: Date;
}
