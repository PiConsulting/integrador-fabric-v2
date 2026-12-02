import { describe, expect, it } from 'vitest';

import { ADMIN_EMAILS } from '../../rayfin/data/admins';
import { ADMIN_EMAILS_FUNCIONES } from '../../rayfin/functions/src/admins';
import { camelToSnake as camelToSnakeFunciones } from '../../rayfin/functions/src/nombres';
import {
  camelToSnake,
  claveTabla,
  destinos,
  nombreSugerido,
  origenLegible,
  problemaFiltroOrigen,
  rutasDeBaja,
  validarTabla,
  type DatosTabla,
} from '@/lib/reglas';

const conexiones = [{ nombre_conexion: 'DW-ORIGEN', tipo_origen: 'SQLSERVER' }];

const base: DatosTabla = {
  nombre: 'dim_clientes',
  proyecto: 'ventas',
  origen: 'erp',
  nombre_destino: '',
  tipo_origen: 'SQLSERVER',
  conector: 'DW-ORIGEN',
  base: 'mi_base',
  esquema: 'erp',
  tabla: 'dim_clientes',
  tipo_carga: 'full',
  campos_claves: 'CliCodigo',
  usar_nolock: false,
  perfil_computo: 'medium',
};

describe('camelToSnake (mismos casos que nb_int_utils)', () => {
  it.each([
    ['CustomerID', 'customer_id'],
    ['IDCliente', 'id_cliente'],
    ['H21xDia', 'h21_x_dia'],
    ['Nro. Factura', 'nro_factura'],
    ['Precio (ARS)', 'precio_ars'],
    ['Año', 'ano'],
    ['Descripción', 'descripcion'],
    ['Ñandú', 'nandu'],
    ['Fecha Emisión', 'fecha_emision'],
    ['CliCodigo', 'cli_codigo'],
    ['CliNroDGI', 'cli_nro_dgi'],
  ])('%s -> %s', (entrada, esperado) => {
    expect(camelToSnake(entrada)).toBe(esperado);
    expect(camelToSnakeFunciones(entrada)).toBe(esperado);
  });

  it('falla si el nombre queda vacío', () => {
    expect(() => camelToSnake('###')).toThrow(/vacío/);
  });
});

describe('destinos', () => {
  it('usa lh_*.<origen>.<tabla>, sin prefijo', () => {
    expect(destinos(base)).toEqual({
      bronze: 'lh_bronze.erp.dim_clientes',
      silver: 'lh_silver.erp.dim_clientes',
    });
  });

  it('el nombre en Silver reemplaza solo el de Silver', () => {
    expect(destinos({ ...base, nombre_destino: 'Clientes' })).toEqual({
      bronze: 'lh_bronze.erp.dim_clientes',
      silver: 'lh_silver.erp.clientes',
    });
  });

  it('sin origen no hay destino; el proyecto no influye', () => {
    expect(destinos({ ...base, origen: '' })).toBeNull();
    expect(destinos({ ...base, proyecto: 'otro' })?.silver).toBe('lh_silver.erp.dim_clientes');
  });
});

describe('rutasDeBaja', () => {
  it('arma las carpetas de Bronze, staging y Silver en snake_case', () => {
    expect(rutasDeBaja({ ...base, nombre_destino: 'ClientesActivos' })).toEqual({
      bronze: 'lh_bronze/Tables/erp/dim_clientes',
      staging: 'lh_bronze/Tables/stg/erp_dim_clientes',
      silver: 'lh_silver/Tables/erp/clientes_activos',
    });
    expect(rutasDeBaja({ ...base, origen: '' })).toBeNull();
  });
});

describe('validarTabla', () => {
  it('acepta una configuración válida', () => {
    expect(validarTabla(base, conexiones)).toEqual({});
  });

  it('exige clave para merge', () => {
    expect(validarTabla({ ...base, tipo_carga: 'merge', campos_claves: '' }, conexiones)).toHaveProperty('campos_claves');
  });

  it('rechaza orígenes no implementados', () => {
    expect(validarTabla({ ...base, tipo_origen: 'REST' }, conexiones).tipo_origen).toMatch(/no está implementado/);
  });

  it('rechaza una conexión inexistente o de otro tipo', () => {
    expect(validarTabla({ ...base, conector: 'OTRA' }, conexiones)).toHaveProperty('conector');
    expect(
      validarTabla(base, [{ nombre_conexion: 'DW-ORIGEN', tipo_origen: 'SAPBW' }]).conector,
    ).toMatch(/SAPBW/);
  });

  it('exige el origen y no la unidad aplicativa', () => {
    expect(validarTabla({ ...base, origen: '' }, conexiones)).toHaveProperty('origen');
    expect(validarTabla({ ...base, unidad_aplicativa: '' }, conexiones)).toEqual({});
  });

  it('rechaza NOLOCK fuera de SQL Server y una tabla con esquema', () => {
    expect(validarTabla({ ...base, tipo_origen: 'SAPBW', usar_nolock: true }, conexiones)).toHaveProperty('usar_nolock');
    expect(validarTabla({ ...base, tabla: 'erp.dim_clientes' }, conexiones)).toHaveProperty('tabla');
  });

  it('valida el umbral de caída de volumen solo en cargas full', () => {
    const full = { ...base, tipo_carga: 'full' as const };
    expect(validarTabla({ ...full, umbral_caida_volumen: 0 }, conexiones)).toEqual({});
    expect(validarTabla({ ...full, umbral_caida_volumen: '' }, conexiones)).toEqual({});
    expect(validarTabla({ ...full, umbral_caida_volumen: 101 }, conexiones)).toHaveProperty('umbral_caida_volumen');
    expect(validarTabla({ ...full, umbral_caida_volumen: 12.5 }, conexiones)).toHaveProperty('umbral_caida_volumen');
  });
});

describe('claveTabla', () => {
  it('normaliza a snake_case para la unicidad', () => {
    expect(claveTabla({ origen: 'erp', nombre: 'DimClientes' })).toBe('erp|dim_clientes');
  });
});

describe('nombreSugerido', () => {
  it('sugiere la tabla del origen en snake_case (espejo 1 a 1)', () => {
    expect(nombreSugerido(base)).toBe('dim_clientes');
    expect(nombreSugerido({ ...base, tabla: 'StkxDep' })).toBe('stkx_dep');
  });
});

describe('incremental', () => {
  it('exige tipo y merge', () => {
    const e = validarTabla({ ...base, columna_incremental: 'FechaMod' }, conexiones);
    expect(e).toHaveProperty('tipo_incremental');
    expect(e).toHaveProperty('columna_incremental');
  });
  it('acepta una incremental completa', () => {
    expect(
      validarTabla(
        { ...base, tipo_carga: 'merge', columna_incremental: 'FechaMod', tipo_incremental: 'fecha', solape: 120 },
        conexiones,
      ),
    ).toEqual({});
  });
  it('exige el solape', () => {
    expect(
      validarTabla({ ...base, tipo_carga: 'merge', columna_incremental: 'FechaMod', tipo_incremental: 'fecha', solape: '' }, conexiones),
    ).toHaveProperty('solape');
  });
});

describe('administradores', () => {
  it('la lista de las funciones coincide con la del modelo', () => {
    expect([...ADMIN_EMAILS_FUNCIONES].sort()).toEqual([...ADMIN_EMAILS].sort());
  });
});

describe('orígenes de archivos', () => {
  const conexionesArchivo = [{ nombre_conexion: 'STG-TICKETS', tipo_origen: 'ADLS' }];
  const archivo: DatosTabla = {
    ...base,
    nombre: 'api_json_tickets',
    tipo_origen: 'ADLS',
    conector: 'STG-TICKETS',
    base: '',
    esquema: '',
    tabla: '',
    contenedor: 'api-json',
    carpeta: 'tickets/*',
    patron_archivo: '*.json',
    formato: 'JSON',
    coleccion_json: 'rows, rows.Detalle',
  };

  it('acepta una configuración válida sin base, esquema ni tabla', () => {
    expect(validarTabla(archivo, conexionesArchivo)).toEqual({});
  });

  it('exige contenedor y formato, y delimitador en CSV', () => {
    const e = validarTabla({ ...archivo, contenedor: '', formato: '' }, conexionesArchivo);
    expect(e).toHaveProperty('contenedor');
    expect(e).toHaveProperty('formato');
    expect(validarTabla({ ...archivo, formato: 'CSV', delimitador: '' }, conexionesArchivo)).toHaveProperty('delimitador');
  });

  it('el incremental es por archivos nuevos, no por columna', () => {
    expect(
      validarTabla({ ...archivo, tipo_carga: 'merge', columna_incremental: 'FechaRecepcion', tipo_incremental: 'fecha', solape: 120 }, conexionesArchivo),
    ).toHaveProperty('columna_incremental');
    expect(
      validarTabla(
        { ...archivo, tipo_carga: 'merge', columna_incremental: '$modificacion_archivo', tipo_incremental: 'fecha', solape: 120 },
        conexionesArchivo,
      ),
    ).toEqual({});
    expect(
      validarTabla({ ...base, columna_incremental: '$modificacion_archivo', tipo_incremental: 'fecha', tipo_carga: 'merge', solape: 0 }, conexiones),
    ).toHaveProperty('columna_incremental');
  });

  it('sugiere nombre y muestra el origen como contenedor/carpeta/archivos', () => {
    expect(nombreSugerido(archivo)).toBe('api_json_tickets');
    expect(origenLegible(archivo)).toBe('api-json/tickets/*/*.json');
    expect(origenLegible(base)).toBe('erp.dim_clientes');
  });
});

describe('arreglos JSON a desanidar', () => {
  const conexionesArchivo = [{ nombre_conexion: 'BLOB', tipo_origen: 'AZBLOB' }];
  const json: DatosTabla = {
    ...base,
    nombre: 'tickets_json',
    tipo_origen: 'AZBLOB',
    conector: 'BLOB',
    base: '',
    esquema: '',
    tabla: '',
    contenedor: 'contenedor-archivos',
    carpeta: 'tickets/*/*/*',
    patron_archivo: '*.json',
    formato: 'JSON',
  };

  it('acepta rutas separadas por coma', () => {
    expect(validarTabla({ ...json, coleccion_json: 'rows, rows.Detalle' }, conexionesArchivo)).toEqual({});
    expect(validarTabla({ ...json, coleccion_json: '' }, conexionesArchivo)).toEqual({});
  });

  it('rechaza JSONPath u otros formatos', () => {
    expect(validarTabla({ ...json, coleccion_json: "$['rows']" }, conexionesArchivo)).toHaveProperty('coleccion_json');
    expect(validarTabla({ ...json, coleccion_json: 'rows[]' }, conexionesArchivo)).toHaveProperty('coleccion_json');
  });
});

describe('desempate', () => {
  it('solo aplica a cargas merge', () => {
    expect(validarTabla({ ...base, tipo_carga: 'merge', campos_claves: 'CliCodigo', columna_desempate: 'FechaMod' }, conexiones)).toEqual({});
    expect(validarTabla({ ...base, tipo_carga: 'full', columna_desempate: 'FechaMod' }, conexiones)).toHaveProperty('columna_desempate');
  });
});

describe('SharePoint (archivos por notebook)', () => {
  const conexionesSp = [{ nombre_conexion: 'SP-SEGURIDAD', tipo_origen: 'SHAREPOINT' }];
  const sp: DatosTabla = {
    ...base,
    origen: 'shp_seguridad',
    nombre: 'vms',
    tipo_origen: 'SHAREPOINT',
    conector: 'SP-SEGURIDAD',
    base: '',
    esquema: '',
    tabla: '',
    contenedor: 'sites/MiSitio',
    carpeta: 'REPORTES/VMS',
    patron_archivo: '*.xlsx',
    formato: 'EXCEL',
    con_encabezado: true,
  };

  it('acepta Excel y CSV', () => {
    expect(validarTabla(sp, conexionesSp)).toEqual({});
    expect(validarTabla({ ...sp, formato: 'CSV', delimitador: ',' }, conexionesSp)).toEqual({});
  });

  it('rechaza formatos que la notebook no lee y Excel fuera de SharePoint', () => {
    expect(validarTabla({ ...sp, formato: 'JSON' }, conexionesSp)).toHaveProperty('formato');
    expect(
      validarTabla({ ...sp, tipo_origen: 'AZBLOB', conector: 'B', contenedor: 'c' }, [{ nombre_conexion: 'B', tipo_origen: 'AZBLOB' }]),
    ).toHaveProperty('formato');
  });

  it('exige el sitio como sites/<nombre>', () => {
    expect(validarTabla({ ...sp, contenedor: 'https://swsbl.sharepoint.com/sites/X' }, conexionesSp)).toHaveProperty('contenedor');
  });
});

describe('nombre sugerido para archivos', () => {
  it('usa el nombre del archivo si el patrón es un archivo puntual', () => {
    expect(nombreSugerido({ tipo_origen: 'SHAREPOINT', contenedor: 'sites/BusinessIntelligence', carpeta: 'General',
      patron_archivo: 'Power BI Workspaces - 200129.xlsx' })).toBe('power_bi_workspaces_200129');
  });
  it('sin archivo puntual usa sitio y carpeta, sin el prefijo sites/', () => {
    expect(nombreSugerido({ tipo_origen: 'SHAREPOINT', contenedor: 'sites/BusinessIntelligence', carpeta: 'General',
      patron_archivo: '*.xlsx' })).toBe('business_intelligence_general');
  });
});

describe('filtro de origen (mismos casos que source_filter_problem)', () => {
  it.each([
    "Empresa = 'AR'",
    "Fecha >= '2024-01-01' AND Estado IN ('A', 'B')",
    "Obs = 'DELETE; DROP TABLE x --'",
    "Id IN (SELECT Id FROM erp.Activos WHERE Activo = 1)",
    "Nombre = 'O''Brien'",
  ])('acepta %s', (f) => {
    expect(problemaFiltroOrigen(f)).toBeNull();
  });

  it.each([
    ['1=1; DROP TABLE erp.x', ';'],
    ['1=1 -- comentario', '--'],
    ['1=1 /* x */', '/*'],
    ["Empresa = 'AR", 'comilla'],
    ['(1=1', 'paréntesis'],
    ['1=1) OR (1=1', 'paréntesis'],
    ['1=1) UNION SELECT * FROM sys.objects WHERE (1=1', 'paréntesis'],
    ['Id IN (SELECT Id FROM x UNION SELECT Id FROM y)', 'UNION'],
    ['Id IN (SELECT Id INTO #t FROM x)', 'INTO'],
    ["1=1 AND exec('x') = 1", 'EXEC'],
    ['xp_cmdshell = 1', 'XP_CMDSHELL'],
  ])('rechaza %s', (f, motivo) => {
    expect(problemaFiltroOrigen(f)).toContain(motivo);
  });

  it('valida el filtro en el formulario', () => {
    expect(validarTabla({ ...base, filtro_origen: '1=1; DELETE FROM x' }, conexiones).filtro_origen).toBeTruthy();
    expect(validarTabla({ ...base, filtro_origen: "Empresa = 'AR'" }, conexiones).filtro_origen).toBeUndefined();
  });
});