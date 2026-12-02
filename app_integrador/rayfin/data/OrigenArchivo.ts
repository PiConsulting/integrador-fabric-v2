import { entity, role, uuid, text, boolean, set } from '@microsoft/rayfin-core';

import { esAdmin } from './admins.js';
import { FORMATOS_ARCHIVO, type FormatoArchivo } from './dominios.js';

/**
 * Extensión de `TablaIngesta` para orígenes de archivos (Azure Storage, Amazon S3 y SharePoint).
 * Relación 1:1 por `tabla_id`. Storage y S3 se leen con el Copy de Fabric; SharePoint, con la notebook
 * `nb_int_ext_sharepoint` (Microsoft Graph).
 */
@entity()
@role('authenticated', 'read')
@role('authenticated', ['create', 'update'], {
  policy: (claims, item) => esAdmin(claims).or(claims.sub.eq(item.owner_id)),
})
@role('authenticated', 'delete', {
  policy: (claims) => esAdmin(claims),
})
export class OrigenArchivo {
  @uuid() id!: string;
  @text({ max: 36, unique: true }) tabla_id!: string;
  /** Container de Azure Storage, bucket de S3 o sitio de SharePoint (`sites/<sitio>`). */
  @text({ min: 1, max: 256 }) contenedor!: string;
  /** Carpeta (prefijo) dentro del contenedor o de la biblioteca de documentos del sitio; en Storage admite comodines. */
  @text({ optional: true, max: 1024 }) carpeta?: string;
  /** Comodín de nombre de archivo (por ejemplo `*.json`). Vacío = todos. */
  @text({ optional: true, max: 256 }) patron_archivo?: string;
  @set(...FORMATOS_ARCHIVO) formato!: FormatoArchivo;
  /** Solo CSV. */
  @text({ optional: true, max: 5 }) delimitador?: string;
  /** Solo CSV y Excel: la primera fila trae los nombres de columna. */
  @boolean() con_encabezado!: boolean;
  /** Solo Excel: hoja a leer. Vacío = la primera. */
  @text({ optional: true, max: 100 }) hoja_excel?: string;
  /**
   * Solo JSON: arreglos que se desanidan en filas al pasar a Silver, separados por coma y en orden
   * (por ejemplo `rows, rows.Detalle`). Los objetos se expanden en columnas. Vacío = un registro por archivo.
   */
  @text({ optional: true, max: 256 }) coleccion_json?: string;
  @text({ max: 128 }) owner_id!: string;
}
