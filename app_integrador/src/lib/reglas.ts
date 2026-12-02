import {
  COLUMNA_MODIFICACION_ARCHIVO,
  EXTENSION_POR_TIPO,
  FORMATOS_ARCHIVO,
  FORMATOS_POR_TIPO,
  TIPOS_CARGA,
  TIPOS_ORIGEN,
  TIPOS_ORIGEN_IMPLEMENTADOS,
  type FormatoArchivo,
  type PerfilComputo,
  type TipoCarga,
  type TipoIncremental,
  type TipoOrigen,
} from '../../rayfin/data/dominios';

/**
 * Réplica de la nomenclatura de `nb_int_utils` (contrato, sección 7).
 * Si cambia allá, hay que cambiarla acá; los tests cubren los mismos casos.
 */
export function camelToSnake(nombre: string): string {
  let s = nombre.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  s = s.trim().replace(/ /g, '_');
  s = s.replace(/([A-Z]\d+)x([A-Z])/g, '$1_x_$2');
  s = s.replace(/(.)([A-Z][a-z]+)/g, '$1_$2');
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
  s = s.replace(/[^0-9a-zA-Z_]+/g, '_');
  s = s.replace(/_+/g, '_');
  s = s.replace(/^_+|_+$/g, '').toLowerCase();
  if (!s) {
    throw new Error(`El nombre '${nombre}' queda vacío al convertirlo a snake_case.`);
  }
  return s;
}

const snakeSeguro = (s?: string): string => {
  try {
    return s?.trim() ? camelToSnake(s) : '';
  } catch {
    return '';
  }
};

/** Datos del formulario: la parte común de la tabla más la extensión de base de datos. */
export interface DatosTabla {
  nombre: string;
  proyecto: string;
  /** Abreviatura del registro de orígenes: esquema de Bronze y Silver. */
  origen: string;
  unidad_aplicativa?: string;
  nombre_destino?: string;
  tipo_origen: TipoOrigen;
  conector: string;
  tipo_carga: TipoCarga;
  campos_claves?: string;
  columna_desempate?: string;
  filtro_destino?: string;
  /** Solo full: % minimo de filas respecto de Silver (vacio = 50, 0 = sin control). */
  umbral_caida_volumen?: number | '';
  columna_incremental?: string;
  tipo_incremental?: TipoIncremental | '';
  solape?: number | '';
  perfil_computo: PerfilComputo;
  // Extensión OrigenBaseDatos
  base: string;
  esquema: string;
  tabla: string;
  filtro_origen?: string;
  usar_nolock: boolean;
  // Extensión OrigenArchivo
  contenedor?: string;
  carpeta?: string;
  patron_archivo?: string;
  formato?: FormatoArchivo | '';
  delimitador?: string;
  con_encabezado?: boolean;
  hoja_excel?: string;
  coleccion_json?: string;
}

export interface ConexionResumen {
  nombre_conexion: string;
  tipo_origen: string;
}

export const esBaseDatos = (t?: TipoOrigen) => !!t && EXTENSION_POR_TIPO[t] === 'base_datos';
export const esArchivo = (t?: TipoOrigen) => !!t && EXTENSION_POR_TIPO[t] === 'archivo';

/** Origen legible: `esquema.tabla` para bases de datos, `contenedor/carpeta/archivos` para archivos. */
export function origenLegible(d: Partial<DatosTabla>): string {
  if (esArchivo(d.tipo_origen)) {
    return [d.contenedor, d.carpeta, d.patron_archivo].filter((x) => x?.trim()).join('/') || '—';
  }
  return d.esquema || d.tabla ? `${d.esquema}.${d.tabla}` : '—';
}

/** Ubicación del origen: la base (bases de datos) o el formato (archivos). */
export const ubicacionOrigen = (d: Partial<DatosTabla>): string =>
  esArchivo(d.tipo_origen) ? (d.formato ?? '') : (d.base ?? '');
/** Incremental de archivos: solo los nuevos según su fecha de modificación en el storage. */
export const esIncrementalArchivo = (d: Partial<DatosTabla>) => d.columna_incremental === COLUMNA_MODIFICACION_ARCHIVO;

/**
 * Nombre sugerido: la tabla del origen (Silver es espejo 1 a 1). En archivos, el nombre del archivo si el patrón
 * es un archivo puntual; si no, contenedor_carpeta (sin el prefijo `sites/` de SharePoint).
 */
export function nombreSugerido(d: Partial<DatosTabla>): string {
  if (esArchivo(d.tipo_origen)) {
    const patron = (d.patron_archivo ?? '').trim();
    if (patron && !/[*?]/.test(patron)) return snakeSeguro(patron.replace(/\.[^.]+$/, ''));
    if (!d.contenedor) return '';
    const contenedor = d.contenedor.replace(/^sites\//i, '');
    const carpeta = (d.carpeta ?? '').replace(/[*?]/g, ' ');
    return snakeSeguro(`${contenedor} ${carpeta}`);
  }
  if (!esBaseDatos(d.tipo_origen) || !d.tabla) return '';
  return snakeSeguro(d.tabla);
}

/** Clave única de la tabla: su destino (`origen|nombre`). */
export function claveTabla(d: Pick<DatosTabla, 'origen' | 'nombre'>): string {
  return [snakeSeguro(d.origen), snakeSeguro(d.nombre)].join('|');
}

/** Destinos que va a generar el integrador (`lh_*.<origen>.<tabla>`); `null` si todavía faltan datos. */
export function destinos(d: Partial<DatosTabla>): { bronze: string; silver: string } | null {
  const schema = snakeSeguro(d.origen);
  const nombre = snakeSeguro(d.nombre);
  if (!schema || !nombre) return null;
  const silver = snakeSeguro(d.nombre_destino) || nombre;
  return { bronze: `lh_bronze.${schema}.${nombre}`, silver: `lh_silver.${schema}.${silver}` };
}

/** Carpetas de OneLake que se borran al dar de baja una tabla con sus datos (misma regla que `darDeBajaTabla`). */
export function rutasDeBaja(d: Partial<DatosTabla>): { bronze: string; staging: string; silver: string } | null {
  const schema = snakeSeguro(d.origen);
  const nombre = snakeSeguro(d.nombre);
  if (!schema || !nombre) return null;
  const silver = snakeSeguro(d.nombre_destino) || nombre;
  return {
    bronze: `lh_bronze/Tables/${schema}/${nombre}`,
    staging: `lh_bronze/Tables/stg/${schema}_${nombre}`,
    silver: `lh_silver/Tables/${schema}/${silver}`,
  };
}

/** Palabras que escriben en el origen o sacan la consulta del WHERE (fuera de los literales de texto). */
const PALABRAS_PROHIBIDAS_FILTRO =
  /\b(insert|update|delete|merge|drop|alter|create|truncate|exec|execute|grant|revoke|deny|into|union|shutdown|backup|restore|dbcc|waitfor|openrowset|openquery|opendatasource|bulk|copy|call|declare|xp_\w+)\b/i;
const MAX_FILTRO = 2000;

/**
 * Motivo por el que `filtro_origen` no es aceptable, o null. El filtro se concatena en el WHERE de la consulta al
 * origen: tiene que ser una condición de solo lectura. Misma regla que `source_filter_problem` del integrador.
 */
export function problemaFiltroOrigen(texto?: string): string | null {
  const f = (texto ?? '').trim();
  if (!f) return null;
  if (f.length > MAX_FILTRO) return `Supera los ${MAX_FILTRO} caracteres.`;
  if ((f.match(/'/g) ?? []).length % 2) return 'Tiene una comilla sin cerrar.';
  const codigo = f.replace(/'(?:[^']|'')*'/g, "''");
  for (const t of [';', '--', '/*', '*/']) {
    if (codigo.includes(t)) return `No puede contener «${t}».`;
  }
  let nivel = 0;
  for (const c of codigo) {
    nivel += c === '(' ? 1 : c === ')' ? -1 : 0;
    if (nivel < 0) break;
  }
  if (nivel !== 0) return 'Tiene paréntesis sin cerrar o de más.';
  const m = codigo.match(PALABRAS_PROHIBIDAS_FILTRO);
  if (m) return `No puede usar ${m[1].toUpperCase()}: solo condiciones de lectura.`;
  return null;
}

/** Errores por campo. Mismas reglas que `validar_cfg_tabla` del integrador. */
export function validarTabla(d: Partial<DatosTabla>, conexionesDev: ConexionResumen[]): Record<string, string> {
  const e: Record<string, string> = {};
  const vacio = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
  const req = (campo: keyof DatosTabla, etiqueta: string) => {
    if (vacio(d[campo])) e[campo] = `${etiqueta} es obligatorio.`;
  };
  req('nombre', 'El nombre');
  req('proyecto', 'El proyecto');
  req('origen', 'El origen');
  req('tipo_origen', 'El tipo de origen');
  req('conector', 'La conexión');
  req('tipo_carga', 'El tipo de carga');
  req('perfil_computo', 'El perfil de cómputo');

  if (esBaseDatos(d.tipo_origen)) {
    req('base', 'La base');
    req('esquema', 'El esquema');
    req('tabla', 'La tabla');
    if (d.tabla?.includes('.')) e.tabla = 'Indicá solo el nombre de la tabla, sin el esquema.';
    const filtro = problemaFiltroOrigen(d.filtro_origen);
    if (filtro) e.filtro_origen = filtro;
  }
  if (esArchivo(d.tipo_origen)) {
    req('contenedor', d.tipo_origen === 'S3' ? 'El bucket' : d.tipo_origen === 'SHAREPOINT' ? 'El sitio' : 'El contenedor');
    req('formato', 'El formato');
    const permitidos = FORMATOS_POR_TIPO[d.tipo_origen as TipoOrigen] ?? FORMATOS_ARCHIVO.filter((f) => f !== 'EXCEL');
    if (d.formato && !permitidos.includes(d.formato)) {
      e.formato = `${d.tipo_origen} admite ${permitidos.join(', ')}.`;
    }
    if (d.tipo_origen === 'SHAREPOINT' && d.contenedor && !/^sites\/[^/]+$/i.test(d.contenedor.trim())) {
      e.contenedor = 'Indicá el sitio como sites/<nombre>, sin el dominio.';
    }
    if (d.formato === 'CSV' && vacio(d.delimitador)) e.delimitador = 'Indicá el delimitador del CSV.';
    const arreglos = (d.coleccion_json ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (d.formato === 'JSON' && arreglos.some((a) => !/^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/.test(a))) {
      e.coleccion_json = 'Indicá rutas separadas por coma, por ejemplo rows, rows.Detalle.';
    }
    if (!vacio(d.columna_incremental) && !esIncrementalArchivo(d)) {
      e.columna_incremental = 'En archivos, la carga incremental es por archivos nuevos (fecha de modificación).';
    }
  } else if (esIncrementalArchivo(d)) {
    e.columna_incremental = 'La carga por archivos nuevos solo aplica a orígenes de archivos.';
  }
  if (d.tipo_origen && !TIPOS_ORIGEN.includes(d.tipo_origen)) {
    e.tipo_origen = 'Tipo de origen inválido.';
  } else if (d.tipo_origen && !TIPOS_ORIGEN_IMPLEMENTADOS.includes(d.tipo_origen)) {
    e.tipo_origen = `${d.tipo_origen} todavía no está implementado en el integrador.`;
  }
  if (d.tipo_carga && !TIPOS_CARGA.includes(d.tipo_carga)) {
    e.tipo_carga = 'Tipo de carga inválido.';
  }
  if (d.tipo_carga === 'merge' && vacio(d.campos_claves)) {
    e.campos_claves = 'La clave es obligatoria para una carga merge.';
  }
  if (!vacio(d.columna_desempate) && d.tipo_carga !== 'merge') {
    e.columna_desempate = 'El desempate solo aplica a cargas merge.';
  }
  if (d.usar_nolock && d.tipo_origen !== 'SQLSERVER') {
    e.usar_nolock = 'NOLOCK solo aplica a SQL Server.';
  }
  if (d.tipo_carga === 'full' && d.umbral_caida_volumen !== '' && d.umbral_caida_volumen !== undefined) {
    const u = Number(d.umbral_caida_volumen);
    if (!Number.isInteger(u) || u < 0 || u > 100) e.umbral_caida_volumen = 'Un entero entre 0 y 100.';
  }
  // Carga incremental (multiorigen.md, sección 4)
  if (!vacio(d.columna_incremental)) {
    if (vacio(d.tipo_incremental)) e.tipo_incremental = 'Indicá si la columna incremental es fecha o número.';
    if (d.tipo_carga !== 'merge') e.columna_incremental = 'La carga incremental requiere tipo de carga merge.';
    if (d.solape === '' || d.solape === undefined) {
      e.solape = 'Indicá el solape (puede ser 0).';
    } else if (Number(d.solape) < 0 || !Number.isInteger(Number(d.solape))) {
      e.solape = 'El solape debe ser un entero mayor o igual a 0.';
    }
  }
  if (d.conector) {
    const con = conexionesDev.find((c) => c.nombre_conexion === d.conector);
    if (!con) {
      e.conector = 'La conexión no existe en DEV.';
    } else if (d.tipo_origen && con.tipo_origen !== d.tipo_origen) {
      e.conector = `La conexión es de tipo ${con.tipo_origen}.`;
    }
  }
  for (const campo of ['nombre', 'proyecto', 'nombre_destino'] as const) {
    const v = d[campo];
    if (v?.trim()) {
      try {
        camelToSnake(v);
      } catch (err) {
        e[campo] = (err as Error).message;
      }
    }
  }
  return e;
}
