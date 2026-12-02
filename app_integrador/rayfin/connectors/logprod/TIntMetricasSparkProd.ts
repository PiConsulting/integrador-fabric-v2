import { entity, date, decimal, int, role, text } from '@microsoft/rayfin-core';
import { Source } from '@microsoft/rayfin-connectors';

// Uso de cómputo Spark por corrida de tabla (lo escribe nb_int_metricas_spark). Solo lectura, sin clave.
@role('authenticated', ['read'])
@entity()
export class TIntMetricasSparkProd extends Source({ schema: 'dbo', table: 't_int_metricas_spark', primaryKey: [] }) {
  @text({ column: 'spark_app_id', max: 8000 }) sparkAppId!: string;
  @text({ optional: true, column: 'livy_id', max: 8000 }) livyId?: string;
  @text({ optional: true, column: 'id_tabla', max: 8000 }) idTabla?: string;
  @text({ optional: true, column: 'id_ejecucion', max: 8000 }) idEjecucion?: string;
  @date({ optional: true }) fecha?: Date;
  @text({ optional: true, column: 'estado_silver', max: 8000 }) estadoSilver?: string;
  @text({ optional: true, column: 'perfil_computo', max: 8000 }) perfilComputo?: string;
  @int({ optional: true, column: 'filas_leidas' }) filasLeidas?: number;
  @int({ optional: true, column: 'duracion_spark_s' }) duracionSparkS?: number;
  @int({ optional: true, column: 'n_executors' }) nExecutors?: number;
  @int({ optional: true, column: 'cores_por_executor' }) coresPorExecutor?: number;
  @decimal({ optional: true, column: 'mem_pico_pct', precision: 18, scale: 1 }) memPicoPct?: number;
  @decimal({ optional: true, column: 'heap_pico_gb', precision: 18, scale: 1 }) heapPicoGb?: number;
  @decimal({ optional: true, column: 'spill_disco_mb', precision: 18, scale: 1 }) spillDiscoMb?: number;
  @decimal({ optional: true, column: 'spill_memoria_mb', precision: 18, scale: 1 }) spillMemoriaMb?: number;
  @decimal({ optional: true, column: 'gc_pct', precision: 18, scale: 1 }) gcPct?: number;
  @decimal({ optional: true, column: 'cpu_pct', precision: 18, scale: 1 }) cpuPct?: number;
  @decimal({ optional: true, column: 'entrada_mb', precision: 18, scale: 1 }) entradaMb?: number;
}
