/** Valores permitidos, alineados con el contrato del integrador (sección 2) y multiorigen.md. */
export const AMBIENTES = ['DEV', 'PROD'] as const;
export type Ambiente = (typeof AMBIENTES)[number];

export const TIPOS_ORIGEN = ['SQLSERVER', 'POSTGRESQL', 'S3', 'REST', 'SAPHANA', 'SAPBW', 'ADLS', 'AZBLOB', 'SHAREPOINT'] as const;
export type TipoOrigen = (typeof TIPOS_ORIGEN)[number];

/** Orígenes que el integrador ya procesa. El resto se rechaza al validar. */
export const TIPOS_ORIGEN_IMPLEMENTADOS: readonly TipoOrigen[] = ['SQLSERVER', 'POSTGRESQL', 'ADLS', 'AZBLOB', 'S3', 'SHAREPOINT'];

/** Implementados pero todavía sin probar contra un origen real (falta la conexión en Fabric). */
export const TIPOS_ORIGEN_SIN_PROBAR: readonly TipoOrigen[] = ['POSTGRESQL', 'ADLS', 'S3'];

/**
 * Orígenes que se leen con una notebook del integrador (Microsoft Graph con credenciales de Key Vault)
 * en lugar de una conexión de Fabric: su conexión guarda los nombres de los secretos, no un id de Fabric.
 */
export const TIPOS_ORIGEN_KEY_VAULT: readonly TipoOrigen[] = ['SHAREPOINT'];

/** Nombre para mostrar de cada tipo de origen. */
export const NOMBRE_TIPO_ORIGEN: Record<TipoOrigen, string> = {
  SQLSERVER: 'SQL Server',
  POSTGRESQL: 'PostgreSQL',
  S3: 'Amazon S3 (archivos)',
  REST: 'API REST',
  SAPHANA: 'SAP HANA',
  SAPBW: 'SAP BW',
  ADLS: 'Azure Data Lake Gen2 (archivos)',
  AZBLOB: 'Azure Blob Storage (archivos)',
  SHAREPOINT: 'SharePoint (archivos)',
};

/** Familia de extensión de metadata que usa cada tipo de origen (multiorigen.md, sección 3). */
export const EXTENSION_POR_TIPO: Record<TipoOrigen, 'base_datos' | 'archivo' | 'rest'> = {
  SQLSERVER: 'base_datos',
  POSTGRESQL: 'base_datos',
  SAPHANA: 'base_datos',
  SAPBW: 'base_datos',
  S3: 'archivo',
  ADLS: 'archivo',
  AZBLOB: 'archivo',
  SHAREPOINT: 'archivo',
  REST: 'rest',
};

export const TIPOS_CARGA = ['merge', 'full'] as const;
export type TipoCarga = (typeof TIPOS_CARGA)[number];

/** Perfil de cómputo de Spark: cada uno corre con su environment (env_int_small/medium/large). */
export const PERFILES_COMPUTO = ['small', 'medium', 'large'] as const;
export type PerfilComputo = (typeof PERFILES_COMPUTO)[number];

export const TIPOS_INCREMENTAL = ['fecha', 'numero'] as const;
export type TipoIncremental = (typeof TIPOS_INCREMENTAL)[number];

/**
 * Columna incremental reservada para orígenes de archivos: "solo archivos nuevos", según su fecha de
 * modificación en el storage (no es una columna del dato). Va con tipo_incremental = 'fecha'.
 */
export const COLUMNA_MODIFICACION_ARCHIVO = '$modificacion_archivo';

export const FORMATOS_ARCHIVO = ['JSON', 'CSV', 'PARQUET', 'EXCEL'] as const;
export type FormatoArchivo = (typeof FORMATOS_ARCHIVO)[number];

/** Formatos que cada tipo de archivo puede leer (EXCEL solo por la notebook de SharePoint). */
export const FORMATOS_POR_TIPO: Partial<Record<TipoOrigen, readonly FormatoArchivo[]>> = {
  SHAREPOINT: ['CSV', 'EXCEL'],
};
