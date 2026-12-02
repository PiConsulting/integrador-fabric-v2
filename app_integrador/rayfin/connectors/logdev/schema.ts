// rayfin/connectors/logdev/schema.ts — log del integrador en DEV (SQL endpoint de lh_int_control, solo lectura).
// El workspace y el SQL endpoint se configuran por instalación en rayfin.yml (INT_LOG_DEV_*).
import type { GraphQLBackedConnector } from '@microsoft/rayfin-connector-fabric-graphql';
import type { ConnectorConfig } from '@microsoft/rayfin-connectors';

import { TIntLogEventos } from './TIntLogEventos.js';
import { TIntMetricasSpark } from './TIntMetricasSpark.js';
import { TIntPerfilSugerido } from './TIntPerfilSugerido.js';

export { TIntLogEventos } from './TIntLogEventos.js';
export { TIntMetricasSpark } from './TIntMetricasSpark.js';
export { TIntPerfilSugerido } from './TIntPerfilSugerido.js';

export const connectorConfig = {
  connector: 'fabric-sqlanalytics',
  operations: ['read'],
  entities: { TIntLogEventos, TIntMetricasSpark, TIntPerfilSugerido },
} as const satisfies ConnectorConfig;

export type LogDEVSchema = GraphQLBackedConnector<
  {
    TIntLogEventos: typeof TIntLogEventos;
    TIntMetricasSpark: typeof TIntMetricasSpark;
    TIntPerfilSugerido: typeof TIntPerfilSugerido;
  },
  typeof connectorConfig
>;
