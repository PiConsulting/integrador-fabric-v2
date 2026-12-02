import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import {
  COLUMNA_MODIFICACION_ARCHIVO,
  FORMATOS_ARCHIVO,
  FORMATOS_POR_TIPO,
  NOMBRE_TIPO_ORIGEN,
  TIPOS_ORIGEN,
  TIPOS_ORIGEN_IMPLEMENTADOS,
  TIPOS_ORIGEN_SIN_PROBAR,
} from '../../rayfin/data/dominios';
import { Aviso, Boton, Campo, Card, Cargando, claseInput, claseInputSinAncho } from '@/components/ui';
import { mensajeError } from '@/lib/formato';
import { useAuth } from '@/hooks/AuthContext';
import { leerAmbientes, useAmbientes } from '@/hooks/useAmbientes';
import { useEsAdmin } from '@/hooks/useEsAdmin';
import {
  destinos,
  esArchivo,
  esBaseDatos,
  esIncrementalArchivo,
  nombreSugerido,
  validarTabla,
  type DatosTabla,
} from '@/lib/reglas';
import {
  guardarOrigen,
  guardarTabla,
  listarConexiones,
  listarOrigenes,
  listarProyectos,
  obtenerTabla,
  type Conexion,
  type SistemaOrigen,
} from '@/services/integrador';
import { eventosDeTabla } from '@/services/monitoreo';

const NUEVO_ORIGEN = '__nuevo_origen__';

const VACIO: DatosTabla = {
  nombre: '',
  proyecto: '',
  origen: '',
  unidad_aplicativa: '',
  nombre_destino: '',
  tipo_origen: 'SQLSERVER',
  conector: '',
  base: '',
  esquema: '',
  tabla: '',
  tipo_carga: 'full',
  campos_claves: '',
  columna_desempate: '',
  filtro_origen: '',
  filtro_destino: '',
  usar_nolock: false,
  columna_incremental: '',
  tipo_incremental: '',
  solape: '',
  umbral_caida_volumen: '',
  perfil_computo: 'medium',
  contenedor: '',
  carpeta: '',
  patron_archivo: '',
  formato: '',
  delimitador: ',',
  con_encabezado: true,
  hoja_excel: '',
  coleccion_json: '',
};

const ETIQUETA_CONTENEDOR: Partial<Record<DatosTabla['tipo_origen'], string>> = { S3: 'Bucket', SHAREPOINT: 'Sitio' };
const PLACEHOLDER_CONTENEDOR: Partial<Record<DatosTabla['tipo_origen'], string>> = {
  S3: 'mi-bucket',
  SHAREPOINT: 'sites/MiSitio',
};
/** EXCEL solo lo lee la notebook de SharePoint; los Copy de Storage y S3 leen JSON, CSV y Parquet. */
const formatosDisponibles = (tipo: DatosTabla['tipo_origen']) =>
  FORMATOS_POR_TIPO[tipo] ?? FORMATOS_ARCHIVO.filter((f) => f !== 'EXCEL');

const PERFILES: { valor: DatosTabla['perfil_computo']; titulo: string; detalle: string }[] = [
  { valor: 'medium', titulo: 'Medium (recomendado)', detalle: 'Starter Pool: arranca en segundos. Sirve para la mayoría de las tablas.' },
  { valor: 'small', titulo: 'Small', detalle: 'Nodos chicos, más baratos. Tarda 2–5 min en arrancar.' },
  { valor: 'large', titulo: 'Large', detalle: 'Nodos grandes para tablas pesadas. Tarda 2–5 min en arrancar.' },
];

export function TablaFormPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const esAdmin = useEsAdmin();
  const { conDev, base } = useAmbientes();
  const [datos, setDatos] = useState<DatosTabla>(VACIO);
  const [conexiones, setConexiones] = useState<Conexion[]>([]);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [tocado, setTocado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sinPermiso, setSinPermiso] = useState(false);
  const [origenes, setOrigenes] = useState<SistemaOrigen[]>([]);
  const [nuevoOrigen, setNuevoOrigen] = useState<{ abreviatura: string; nombre: string } | null>(null);
  const [errorOrigen, setErrorOrigen] = useState<string | null>(null);
  const [proyectos, setProyectos] = useState<string[]>([]);
  const [idOrigen, setIdOrigen] = useState<string | undefined>();
  const [nombreEditado, setNombreEditado] = useState(false);
  /** Al editar: destinos con los que se abrió la tabla y si ya tuvo alguna corrida. */
  const [destinoOriginal, setDestinoOriginal] = useState<ReturnType<typeof destinos>>(null);
  const [conCorridas, setConCorridas] = useState(false);

  useEffect(() => {
    let cancelado = false;
    (async () => {
      try {
        const [cons, origs, proys, tabla] = await Promise.all([
          listarConexiones(),
          listarOrigenes(),
          listarProyectos(),
          id ? obtenerTabla(id) : Promise.resolve(null),
        ]);
        if (cancelado) return;
        setConexiones(cons);
        setOrigenes(origs);
        setProyectos(proys);
        if (id) {
          if (!tabla) throw new Error('La tabla no existe.');
          setSinPermiso(!esAdmin && tabla.owner_id !== user?.id);
          setDatos({ ...VACIO, ...Object.fromEntries(Object.entries(tabla).map(([k, v]) => [k, v ?? ''])) } as DatosTabla);
          setIdOrigen(tabla.id_origen);
          setNombreEditado(true);
          setDestinoOriginal(destinos(tabla));
          // Si no se puede leer el log, no se advierte sobre el cambio de destino.
          leerAmbientes()
            .then((a) => eventosDeTabla(id, a.configurados, 1))
            .then((ev) => {
              if (!cancelado) setConCorridas(ev.length > 0);
            })
            .catch(() => {});
        }
      } catch (err) {
        if (!cancelado) setError(mensajeError(err));
      } finally {
        if (!cancelado) setCargando(false);
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [id, esAdmin, user]);

  // Orígenes activos, más el de la tabla si se desactivó después (para no perderlo al editar).
  const opcionesOrigen = origenes.filter((o) => o.activo || o.abreviatura === datos.origen);

  // Alta rápida de un origen sin salir del formulario (solo administradores, igual que la pantalla Orígenes).
  async function crearOrigen() {
    if (!nuevoOrigen) return;
    const abreviatura = nuevoOrigen.abreviatura.trim();
    if (!/^[a-z][a-z0-9_]*$/.test(abreviatura)) {
      setErrorOrigen('La abreviatura va en snake_case: minúsculas, números y guion bajo, empezando con una letra.');
      return;
    }
    if (!nuevoOrigen.nombre.trim()) {
      setErrorOrigen('Indicá el nombre del sistema.');
      return;
    }
    try {
      await guardarOrigen({ abreviatura, nombre: nuevoOrigen.nombre, activo: true });
      setOrigenes(await listarOrigenes());
      set('origen', abreviatura);
      setNuevoOrigen(null);
      setErrorOrigen(null);
    } catch (err) {
      const m = mensajeError(err);
      setErrorOrigen(/unique|duplicate|UNIQUE/i.test(m) ? 'Ya existe un origen con esa abreviatura.' : m);
    }
  }

  // Las tablas se dan de alta contra las conexiones de DEV; sin ambiente DEV, contra las de PROD.
  const conexionesBase = useMemo(
    () => conexiones.filter((c) => c.ambiente === base && c.activo),
    [conexiones, base],
  );
  const opcionesConexion = conexionesBase.filter((c) => c.tipo_origen === datos.tipo_origen);
  const errores = validarTabla(datos, conexionesBase);
  const hayErrores = Object.keys(errores).length > 0;
  const previa = destinos(datos);
  const cambiaDestino =
    conCorridas &&
    !!destinoOriginal &&
    !!previa &&
    (previa.bronze !== destinoOriginal.bronze || previa.silver !== destinoOriginal.silver);
  const err = (campo: keyof DatosTabla) => (tocado ? errores[campo] : undefined);

  // El nombre se sugiere (tabla del origen o contenedor_carpeta) hasta que el usuario lo edite.
  const set = <K extends keyof DatosTabla>(campo: K, valor: DatosTabla[K]) =>
    setDatos((d) => {
      const nuevo = { ...d, [campo]: valor };
      if (!nombreEditado && campo !== 'nombre') nuevo.nombre = nombreSugerido(nuevo);
      return nuevo;
    });

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setTocado(true);
    if (hayErrores) return;
    setGuardando(true);
    setError(null);
    try {
      const nuevoId = await guardarTabla(datos, id, idOrigen);
      navigate(`/tablas/${nuevoId}`);
    } catch (err) {
      const m = mensajeError(err);
      setError(
        /unique|duplicate|UNIQUE|clave/i.test(m)
          ? 'Ya existe una tabla con ese nombre en ese origen.'
          : m,
      );
    } finally {
      setGuardando(false);
    }
  }

  if (cargando) return <Cargando />;
  if (sinPermiso) {
    return <Aviso>Solo el dueño de la tabla o un administrador pueden editarla.</Aviso>;
  }

  return (
    <form onSubmit={(e) => void enviar(e)} className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-ink">{id ? 'Editar tabla' : 'Nueva tabla'}</h1>
        <p className="text-sm text-gray-500">
          {id
            ? 'Los cambios se aplican en la próxima carga.'
            : conDev
              ? 'La tabla queda activa en DEV. La habilitación en PROD la hace un administrador.'
              : 'La tabla empieza a cargarse cuando un administrador la habilita en PROD.'}
        </p>
      </div>

      {error && <Aviso>{error}</Aviso>}

      <Card titulo="Origen">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Campo etiqueta="Tipo de origen" error={err('tipo_origen')}>
            <select
              className={claseInput}
              value={datos.tipo_origen}
              onChange={(e) => {
                set('tipo_origen', e.target.value as DatosTabla['tipo_origen']);
                set('conector', '');
                // El incremental de archivos y el de bases de datos no son intercambiables.
                set('columna_incremental', '');
                set('tipo_incremental', '');
              }}
            >
              {TIPOS_ORIGEN.map((t) => (
                <option key={t} value={t} disabled={!TIPOS_ORIGEN_IMPLEMENTADOS.includes(t)}>
                  {NOMBRE_TIPO_ORIGEN[t]}
                  {!TIPOS_ORIGEN_IMPLEMENTADOS.includes(t) ? ' (próximamente)' : ''}
                  {TIPOS_ORIGEN_SIN_PROBAR.includes(t) ? ' (sin probar)' : ''}
                </option>
              ))}
            </select>
          </Campo>
          <Campo
            etiqueta="Conexión"
            ayuda={opcionesConexion.length === 0 ? `No hay conexiones de este tipo en ${base}. Pedila a un administrador.` : undefined}
            error={err('conector')}
          >
            <select className={claseInput} value={datos.conector} onChange={(e) => set('conector', e.target.value)}>
              <option value="">Seleccioná…</option>
              {opcionesConexion.map((c) => (
                <option key={c.id} value={c.nombre_conexion}>
                  {c.nombre_conexion}
                  {c.descripcion ? ` — ${c.descripcion}` : ''}
                </option>
              ))}
            </select>
          </Campo>
          {esBaseDatos(datos.tipo_origen) && (
            <>
              <Campo etiqueta="Base" error={err('base')}>
                <input className={claseInput} value={datos.base} onChange={(e) => set('base', e.target.value)} placeholder="mi_base" />
              </Campo>
              <Campo etiqueta="Esquema" error={err('esquema')}>
                <input className={claseInput} value={datos.esquema} onChange={(e) => set('esquema', e.target.value)} placeholder="dbo" />
              </Campo>
              <Campo etiqueta="Tabla o vista" ayuda="Sin el esquema." error={err('tabla')}>
                <input className={claseInput} value={datos.tabla} onChange={(e) => set('tabla', e.target.value)} />
              </Campo>
              {datos.tipo_origen === 'SQLSERVER' && (
                <Campo
                  etiqueta="Lectura sin bloqueo (NOLOCK)"
                  ayuda="Solo SQL Server. Puede leer datos no confirmados."
                  error={err('usar_nolock')}
                >
                  <label className="flex items-center gap-2 pt-2 text-sm text-gray-700">
                    <input type="checkbox" checked={datos.usar_nolock} onChange={(e) => set('usar_nolock', e.target.checked)} />
                    Usar WITH (NOLOCK)
                  </label>
                </Campo>
              )}
              <div className="sm:col-span-2">
                <Campo
                  etiqueta="Filtro fijo de origen (opcional)"
                  ayuda="WHERE adicional sobre el origen, con sus nombres de columna (por ejemplo, Empresa = 'AR'). Se aplica siempre."
                  error={err('filtro_origen')}
                >
                  <input className={claseInput} value={datos.filtro_origen} onChange={(e) => set('filtro_origen', e.target.value)} />
                </Campo>
              </div>
            </>
          )}
          {esArchivo(datos.tipo_origen) && (
            <>
              <Campo
                etiqueta={ETIQUETA_CONTENEDOR[datos.tipo_origen] ?? 'Contenedor'}
                ayuda={datos.tipo_origen === 'SHAREPOINT' ? 'Ruta del sitio, por ejemplo sites/MiSitio.' : undefined}
                error={err('contenedor')}
              >
                <input
                  className={claseInput}
                  value={datos.contenedor}
                  onChange={(e) => set('contenedor', e.target.value)}
                  placeholder={PLACEHOLDER_CONTENEDOR[datos.tipo_origen] ?? 'api-json'}
                />
              </Campo>
              <Campo
                etiqueta="Carpeta (opcional)"
                ayuda={
                  datos.tipo_origen === 'SHAREPOINT'
                    ? 'Carpeta dentro de la biblioteca de documentos del sitio; se leen solo los archivos de esa carpeta.'
                    : 'Admite comodines, por ejemplo tickets/* para todas las subcarpetas.'
                }
              >
                <input
                  className={claseInput}
                  value={datos.carpeta}
                  onChange={(e) => set('carpeta', e.target.value)}
                  placeholder={datos.tipo_origen === 'SHAREPOINT' ? 'REPORTES/2024' : 'tickets/*'}
                />
              </Campo>
              <Campo etiqueta="Archivos (opcional)" ayuda="Comodín del nombre. Vacío = todos los archivos de la carpeta.">
                <input
                  className={claseInput}
                  value={datos.patron_archivo}
                  onChange={(e) => set('patron_archivo', e.target.value)}
                  placeholder={datos.tipo_origen === 'SHAREPOINT' ? '*.xlsx' : '*.json'}
                />
              </Campo>
              <Campo etiqueta="Formato" error={err('formato')}>
                <select
                  className={claseInput}
                  value={datos.formato}
                  onChange={(e) => set('formato', e.target.value as DatosTabla['formato'])}
                >
                  <option value="">Seleccioná…</option>
                  {formatosDisponibles(datos.tipo_origen).map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </Campo>
              {datos.formato === 'EXCEL' && (
                <Campo etiqueta="Hoja (opcional)" ayuda="Nombre de la hoja. Vacío = la primera.">
                  <input
                    className={claseInput}
                    value={datos.hoja_excel}
                    onChange={(e) => set('hoja_excel', e.target.value)}
                    placeholder="Hoja1"
                  />
                </Campo>
              )}
              {(datos.formato === 'CSV' || datos.formato === 'EXCEL') && (
                <>
                  {datos.formato === 'CSV' && (
                    <Campo
                      etiqueta="Delimitador"
                      ayuda="Si el archivo empieza con una línea SEP=…, se usa ese separador."
                      error={err('delimitador')}
                    >
                      <input
                        className={claseInput}
                        value={datos.delimitador}
                        onChange={(e) => set('delimitador', e.target.value)}
                        placeholder=","
                      />
                    </Campo>
                  )}
                  <Campo etiqueta="Encabezado">
                    <label className="flex items-center gap-2 pt-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={!!datos.con_encabezado}
                        onChange={(e) => set('con_encabezado', e.target.checked)}
                      />
                      La primera fila trae los nombres de columna
                    </label>
                  </Campo>
                </>
              )}
              {datos.formato === 'JSON' && (
                <div className="sm:col-span-2">
                  <Campo
                    etiqueta="Arreglos a desanidar (opcional)"
                    ayuda="Arreglos del JSON que se convierten en filas, separados por coma y en orden; por ejemplo rows, rows.Detalle. Los objetos se expanden en columnas y los nombres quedan sin la ruta (rows.Detalle.Cantidad → Cantidad). Un arreglo vacío no genera filas."
                    error={err('coleccion_json')}
                  >
                    <input
                      className={claseInput}
                      value={datos.coleccion_json}
                      onChange={(e) => set('coleccion_json', e.target.value)}
                      placeholder="rows, rows.Detalle"
                    />
                  </Campo>
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      <Card titulo="Carga">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Campo
            etiqueta="Tipo de carga"
            ayuda={
              datos.tipo_carga === 'merge'
                ? 'Inserta y actualiza por clave.'
                : 'Reemplaza Silver completo, o la ventana del filtro de destino.'
            }
            error={err('tipo_carga')}
          >
            <select
              className={claseInput}
              value={datos.tipo_carga}
              onChange={(e) => set('tipo_carga', e.target.value as DatosTabla['tipo_carga'])}
            >
              <option value="full">full</option>
              <option value="merge">merge</option>
            </select>
          </Campo>
          <Campo
            etiqueta={`Clave${datos.tipo_carga === 'merge' ? '' : ' (opcional)'}`}
            ayuda="Columnas con el nombre del origen, separadas por coma."
            error={err('campos_claves')}
          >
            <input
              className={claseInput}
              value={datos.campos_claves}
              onChange={(e) => set('campos_claves', e.target.value)}
              placeholder="LocCodigo"
            />
          </Campo>
          {datos.tipo_carga === 'merge' && (
            <Campo
              etiqueta="Desempate (opcional)"
              ayuda="Si una clave llega repetida con valores distintos en la misma carga, se conserva la fila con el mayor valor de esta columna (por ejemplo, la fecha de recepción). Vacío = la carga falla."
              error={err('columna_desempate')}
            >
              <input
                className={claseInput}
                value={datos.columna_desempate}
                onChange={(e) => set('columna_desempate', e.target.value)}
                placeholder="FechaRecepcion"
              />
            </Campo>
          )}
          {datos.tipo_carga === 'full' && (
            <>
              <div className="sm:col-span-2">
                <Campo
                  etiqueta="Filtro de destino (opcional)"
                  ayuda="Condición sobre Silver, con los nombres en snake_case. Si está vacío, la carga full reemplaza toda la tabla."
                >
                  <input
                    className={claseInput}
                    value={datos.filtro_destino}
                    onChange={(e) => set('filtro_destino', e.target.value)}
                  />
                </Campo>
              </div>
              <Campo
                etiqueta="Caída de volumen (%)"
                ayuda="La carga falla sin tocar Silver si trae menos de este % de las filas actuales. Vacío: 50; 0: sin control."
                error={err('umbral_caida_volumen')}
              >
                <input
                  type="number"
                  min={0}
                  max={100}
                  className={`${claseInputSinAncho} w-24`}
                  value={datos.umbral_caida_volumen ?? ''}
                  placeholder="50"
                  onChange={(e) => set('umbral_caida_volumen', e.target.value === '' ? '' : Number(e.target.value))}
                />
              </Campo>
            </>
          )}
        </div>
      </Card>

      <Card titulo="Carga incremental (opcional)">
        {esArchivo(datos.tipo_origen) ? (
          <>
            <p className="mb-4 text-xs text-gray-500">
              Lee solo los archivos nuevos o modificados desde la última carga OK (según su fecha de modificación en el
              storage), como máximo hasta el día anterior a la fecha de proceso (D-1). La primera carga lee todos hasta
              D-1. Requiere tipo de carga merge.
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Campo etiqueta="Archivos nuevos" error={err('columna_incremental')}>
                <label className="flex items-center gap-2 pt-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={esIncrementalArchivo(datos)}
                    onChange={(e) => {
                      set('columna_incremental', e.target.checked ? COLUMNA_MODIFICACION_ARCHIVO : '');
                      set('tipo_incremental', e.target.checked ? 'fecha' : '');
                      set('solape', e.target.checked ? 120 : '');
                    }}
                  />
                  Leer solo archivos nuevos
                </label>
              </Campo>
              <Campo etiqueta="Solape" ayuda="Minutos que se vuelven a mirar, para no perder archivos que llegan tarde." error={err('solape')}>
                <input
                  type="number"
                  min={0}
                  className={claseInput}
                  value={datos.solape}
                  disabled={!esIncrementalArchivo(datos)}
                  onChange={(e) => set('solape', e.target.value === '' ? '' : Number(e.target.value))}
                  placeholder="120"
                />
              </Campo>
            </div>
          </>
        ) : (
          <>
        <p className="mb-4 text-xs text-gray-500">
          Trae solo lo nuevo desde la última carga OK, según una columna del origen, y como máximo hasta el día anterior a
          la fecha de proceso (D-1) si la columna es de fecha. La primera carga trae todo hasta D-1. Requiere tipo de
          carga merge. No detecta registros borrados en el origen; si eso importa, usá carga full (que trae todo,
          incluido el día actual).
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Campo etiqueta="Columna incremental" ayuda="Nombre en el origen, por ejemplo FechaModificacion." error={err('columna_incremental')}>
            <input
              className={claseInput}
              value={datos.columna_incremental}
              onChange={(e) => set('columna_incremental', e.target.value)}
            />
          </Campo>
          <Campo etiqueta="Tipo de la columna" error={err('tipo_incremental')}>
            <select
              className={claseInput}
              value={datos.tipo_incremental}
              disabled={!datos.columna_incremental?.trim()}
              onChange={(e) => {
                const tipo = e.target.value as DatosTabla['tipo_incremental'];
                set('tipo_incremental', tipo);
                if (datos.solape === '') set('solape', tipo === 'fecha' ? 120 : 0);
              }}
            >
              <option value="">Seleccioná…</option>
              <option value="fecha">Fecha</option>
              <option value="numero">Número</option>
            </select>
          </Campo>
          <Campo
            etiqueta="Solape"
            ayuda={datos.tipo_incremental === 'numero' ? 'Unidades que se vuelven a leer.' : 'Minutos que se vuelven a leer, para no perder registros que llegan tarde.'}
            error={err('solape')}
          >
            <input
              type="number"
              min={0}
              className={claseInput}
              value={datos.solape}
              disabled={!datos.columna_incremental?.trim()}
              onChange={(e) => set('solape', e.target.value === '' ? '' : Number(e.target.value))}
              placeholder="120"
            />
          </Campo>
        </div>
          </>
        )}
      </Card>

      <Card titulo="Cómputo">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {PERFILES.map((p) => (
            <label
              key={p.valor}
              className={`cursor-pointer rounded-lg border p-3 text-sm ${
                datos.perfil_computo === p.valor ? 'border-brand-600 bg-brand-50' : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold text-ink">
                <input
                  type="radio"
                  name="perfil"
                  checked={datos.perfil_computo === p.valor}
                  onChange={() => set('perfil_computo', p.valor)}
                />
                {p.titulo}
              </div>
              <p className="mt-1 text-xs text-gray-500">{p.detalle}</p>
            </label>
          ))}
        </div>
      </Card>

      <Card titulo="Destino">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Campo
            etiqueta="Origen (esquema de Bronze y Silver)"
            ayuda={
              origenes.length === 0
                ? 'No hay orígenes cargados: pedile a un administrador que dé de alta el sistema fuente.'
                : 'Sistema fuente según el registro de orígenes. Si falta, lo da de alta un administrador.'
            }
            error={err('origen')}
          >
            <select
              className={claseInput}
              value={datos.origen}
              onChange={(e) => {
                if (e.target.value === NUEVO_ORIGEN) {
                  setNuevoOrigen({ abreviatura: '', nombre: '' });
                } else {
                  set('origen', e.target.value);
                }
              }}
            >
              <option value="">Seleccioná…</option>
              {opcionesOrigen.map((o) => (
                <option key={o.abreviatura} value={o.abreviatura}>
                  {o.abreviatura} — {o.nombre}
                </option>
              ))}
              {esAdmin && <option value={NUEVO_ORIGEN}>+ Nuevo origen…</option>}
            </select>
            {nuevoOrigen && (
              <div className="mt-2 space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3">
                <input
                  className={`${claseInput} font-mono`}
                  placeholder="abreviatura (por ejemplo sp_bi)"
                  value={nuevoOrigen.abreviatura}
                  onChange={(e) => setNuevoOrigen({ ...nuevoOrigen, abreviatura: e.target.value })}
                />
                <input
                  className={claseInput}
                  placeholder="Sistema (por ejemplo SharePoint Business Intelligence)"
                  value={nuevoOrigen.nombre}
                  onChange={(e) => setNuevoOrigen({ ...nuevoOrigen, nombre: e.target.value })}
                />
                {errorOrigen && <p className="text-xs text-red-600">{errorOrigen}</p>}
                <div className="flex justify-end gap-2">
                  <Boton onClick={() => { setNuevoOrigen(null); setErrorOrigen(null); }}>Cancelar</Boton>
                  <Boton variante="primario" onClick={() => void crearOrigen()}>Crear origen</Boton>
                </div>
              </div>
            )}
          </Campo>
          <Campo
            etiqueta="Nombre de la tabla"
            ayuda={nombreEditado ? 'Nombre en Bronze y Silver; en snake_case.' : 'Se sugiere el nombre de la tabla del origen; podés cambiarlo.'}
            error={err('nombre')}
          >
            <input
              className={claseInput}
              value={datos.nombre}
              onChange={(e) => {
                setNombreEditado(true);
                set('nombre', e.target.value);
              }}
            />
          </Campo>
          <Campo
            etiqueta="Proyecto"
            ayuda="Agrupa tablas para filtrar corridas y en el log. No cambia dónde quedan las tablas."
            error={err('proyecto')}
          >
            <input
              className={claseInput}
              list="proyectos-existentes"
              value={datos.proyecto}
              placeholder="ventas_sell_out"
              onChange={(e) => set('proyecto', e.target.value)}
            />
            <datalist id="proyectos-existentes">
              {proyectos.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </Campo>
          <Campo
            etiqueta="Nombre en Silver (opcional)"
            ayuda="Solo si en Silver tiene que llamarse distinto que en Bronze."
            error={err('nombre_destino')}
          >
            <input
              className={claseInput}
              value={datos.nombre_destino}
              onChange={(e) => set('nombre_destino', e.target.value)}
            />
          </Campo>
        </div>
        <div className="mt-4 rounded-lg bg-gray-50 p-4 text-sm">
          <p className="font-medium text-gray-700">Así va a quedar</p>
          {previa ? (
            <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-y-1 font-mono text-xs text-gray-700">
              <dt className="text-gray-500">Bronze</dt>
              <dd>{previa.bronze}</dd>
              <dt className="text-gray-500">Silver</dt>
              <dd>{previa.silver}</dd>
            </dl>
          ) : (
            <p className="mt-1 text-xs text-gray-500">Completá el origen y el nombre de la tabla.</p>
          )}
          {cambiaDestino && destinoOriginal && (
            <div className="mt-3">
              <Aviso tono="amarillo">
                Esta tabla ya tiene datos en <span className="font-mono">{destinoOriginal.silver}</span>. Cambiar el
                destino crea tablas nuevas y las actuales dejan de actualizarse. Si es lo que querés, después dá de baja o
                borrá las anteriores.
              </Aviso>
            </div>
          )}
        </div>
      </Card>

      <div className="flex justify-end gap-3">
        <Link to={id ? `/tablas/${id}` : '/tablas'}>
          <Boton>Cancelar</Boton>
        </Link>
        <Boton type="submit" variante="primario" disabled={guardando || (tocado && hayErrores)}>
          {guardando ? 'Guardando…' : id ? 'Guardar cambios' : 'Dar de alta'}
        </Boton>
      </div>
    </form>
  );
}
