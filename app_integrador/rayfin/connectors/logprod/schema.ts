// rayfin/connectors/logprod/schema.ts — log del integrador en PROD (SQL endpoint de lh_int_control, solo lectura).
// El workspace y el SQL endpoint se configuran por instalación en rayfin.yml (INT_LOG_PROD_*).
import type { GraphQLBackedConnector } from '@microsoft/rayfin-connector-fabric-graphql';
import type { ConnectorConfig } from '@microsoft/rayfin-connectors';

import { TIntLogEventosProd } from './TIntLogEventosProd.js';
import { TIntMetricasSparkProd } from './TIntMetricasSparkProd.js';
import { TIntPerfilSugeridoProd } from './TIntPerfilSugeridoProd.js';

export { TIntLogEventosProd } from './TIntLogEventosProd.js';
export { TIntMetricasSparkProd } from './TIntMetricasSparkProd.js';
export { TIntPerfilSugeridoProd } from './TIntPerfilSugeridoProd.js';

export const connectorConfig = {
  connector: 'fabric-sqlanalytics',
  operations: ['read'],
  entities: { TIntLogEventosProd, TIntMetricasSparkProd, TIntPerfilSugeridoProd },
} as const satisfies ConnectorConfig;

export type LogPRODSchema = GraphQLBackedConnector<
  {
    TIntLogEventosProd: typeof TIntLogEventosProd;
    TIntMetricasSparkProd: typeof TIntMetricasSparkProd;
    TIntPerfilSugeridoProd: typeof TIntPerfilSugeridoProd;
  },
  typeof connectorConfig
>;
