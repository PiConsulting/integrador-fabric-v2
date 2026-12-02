import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import { AccionesTabla } from '@/components/AccionesTabla';
import { BotonActualizar } from '@/components/BotonActualizar';
import { SelectorPerfil } from '@/components/SelectorPerfil';
import { TextoExpandible } from '@/components/TextoExpandible';
import { Aviso, Badge, Boton, Card, Cargando, EstadoBadge, claseInputSinAncho } from '@/components/ui';
import { fmtDuracion, fmtFecha, fmtNum, mensajeError } from '@/lib/formato';
import { useAuth } from '@/hooks/AuthContext';
import { useAlTerminarCarga, useEnCurso } from '@/hooks/cargas';
import { leerAmbientes, useAmbientes } from '@/hooks/useAmbientes';
import { useEsAdmin } from '@/hooks/useEsAdmin';
import { NOMBRE_TIPO_ORIGEN } from '../../rayfin/data/dominios';
import { destinos, esArchivo, esIncrementalArchivo, origenLegible, ubicacionOrigen } from '@/lib/reglas';
import {
  agregarHorario,
  eliminarHorario,
  listarHabilitaciones,
  listarHorarios,
  obtenerProgramacion,
  obtenerTabla,
  sincronizarProgramacion,
  type Habilitacion,
  type Horario,
  type Tabla,
} from '@/services/integrador';
import {
  agruparCorridas,
  agruparEjecuciones,
  eventosDeTabla,
  metricasDeTabla,
  perfilesSugeridos,
  requiereCambio,
  textoDisparo,
  type Corrida,
  type Ejecucion,
  type MetricaSpark,
  type PerfilSugerido,
} from '@/services/monitoreo';

export function TablaDetallePage() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const esAdmin = useEsAdmin();
  const { conDev, configurados } = useAmbientes();
  const estaEnCurso = useEnCurso();
  const [tabla, setTabla] = useState<Tabla | null>(null);
  const [hab, setHab] = useState<Habilitacion | undefined>();
  const [horarios, setHorarios] = useState<Horario[]>([]);
  const [corridas, setCorridas] = useState<Corrida[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorLog, setErrorLog] = useState<string | null>(null);
  const [metricas, setMetricas] = useState<MetricaSpark[]>([]);
  const [sugerencia, setSugerencia] = useState<PerfilSugerido | undefined>();

  /** Devuelve false si no se pudo leer la tabla o su log (el botón Actualizar lo muestra como error). */
  const cargar = useCallback(async (): Promise<boolean> => {
    setError(null);
    let ok = true;
    try {
      const [t, h, hs] = await Promise.all([obtenerTabla(id), listarHabilitaciones(), listarHorarios(id)]);
      setTabla(t);
      setHab(h.get(id));
      setHorarios(hs);
    } catch (err) {
      setError(mensajeError(err));
      ok = false;
    } finally {
      setCargando(false);
    }
    const ambientes = await leerAmbientes();
    try {
      // Con DEV y PROD configurados, el historial junta los dos logs.
      setCorridas(agruparCorridas(await eventosDeTabla(id, ambientes.configurados)));
      setErrorLog(null);
    } catch (err) {
      setErrorLog(mensajeError(err));
      ok = false;
    }
    // Métricas de Spark: opcionales; si todavía no existen las tablas, la ficha se muestra igual.
    try {
      const [m, s] = await Promise.all([metricasDeTabla(ambientes.base, id), perfilesSugeridos(ambientes.base)]);
      setMetricas(m);
      setSugerencia(s.get(id.toLowerCase()));
    } catch {
      setMetricas([]);
      setSugerencia(undefined);
    }
    return ok;
  }, [id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useAlTerminarCarga((tablaId) => {
    if (tablaId.toLowerCase() === id.toLowerCase()) void cargar();
  });

  if (cargando) return <Cargando />;
  if (!tabla) return <Aviso>{error ?? 'La tabla no existe.'}</Aviso>;

  const puedeEditar = esAdmin || tabla.owner_id === user?.id;
  const dest = destinos(tabla);
  const ejecuciones = agruparEjecuciones(corridas);
  const enCurso = estaEnCurso(tabla.id, ejecuciones[0]);

  return (
    <div className="space-y-6">
      {/* Título a la izquierda (puede cortar), badges y acciones a la derecha siempre en una sola línea. */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <Link to="/tablas" className="text-sm text-gray-500 hover:text-gray-700">
            ← Tablas
          </Link>
          <h1 className="mt-1 truncate text-xl font-semibold text-ink" title={origenLegible(tabla)}>
            {tabla.origen ? `${tabla.origen}.${tabla.nombre}` : origenLegible(tabla)}
          </h1>
          <p
            className="truncate text-sm text-gray-500"
            title={`${origenLegible(tabla)} · alta de ${tabla.creado_por} el ${fmtFecha(tabla.creado_en)}`}
          >
            {origenLegible(tabla)} · proyecto {tabla.proyecto} · {ubicacionOrigen(tabla)} · alta de {tabla.creado_por} el{' '}
            {fmtFecha(tabla.creado_en)}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          <div className="flex flex-nowrap justify-end gap-2">
            {enCurso && <EstadoBadge estado="EN_CURSO" />}
            {conDev &&
              (tabla.activo_dev ? <Badge tono="verde">DEV activa</Badge> : <Badge tono="amarillo">DEV pausada</Badge>)}
            {hab?.activo ? <Badge tono="verde">PROD habilitada</Badge> : <Badge tono="gris">PROD no habilitada</Badge>}
          </div>
          <AccionesTabla tabla={tabla} hab={hab} enCurso={enCurso} conBaja onCambio={cargar} />
        </div>
      </div>

      {error && <Aviso>{error}</Aviso>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card titulo="Configuración">
            {/* Dos columnas de datos; los destinos ocupan el ancho completo para que no corten. */}
            <dl className="grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
              <Dato etiqueta="Origen">
                {NOMBRE_TIPO_ORIGEN[tabla.tipo_origen] ?? tabla.tipo_origen} · {tabla.conector}
              </Dato>
              <Dato etiqueta="Carga">{tabla.tipo_carga}</Dato>
              <Dato etiqueta="Clave" mono>
                {tabla.campos_claves || '—'}
              </Dato>
              {tabla.columna_desempate && (
                <Dato etiqueta="Desempate" mono>
                  mayor {tabla.columna_desempate}
                </Dato>
              )}
              {esArchivo(tabla.tipo_origen) ? (
                <Dato etiqueta="Formato" mono>
                  {tabla.formato}
                  {tabla.formato === 'CSV' &&
                    ` · delimitador "${tabla.delimitador}"${tabla.con_encabezado ? ' · con encabezado' : ''}`}
                  {tabla.formato === 'EXCEL' &&
                    ` · hoja ${tabla.hoja_excel || '(primera)'}${tabla.con_encabezado ? ' · con encabezado' : ''}`}
                  {tabla.formato === 'JSON' && tabla.coleccion_json && ` · desanida ${tabla.coleccion_json}`}
                </Dato>
              ) : (
                <Dato etiqueta="Filtro origen" mono>
                  {tabla.filtro_origen || '—'}
                </Dato>
              )}
              {tabla.tipo_carga === 'full' && (
                <Dato etiqueta="Filtro destino" mono>
                  {tabla.filtro_destino || 'toda la tabla'}
                </Dato>
              )}
              {tabla.tipo_carga === 'full' && (
                <Dato etiqueta="Caída de volumen">
                  {tabla.umbral_caida_volumen === 0
                    ? 'Sin control'
                    : `Falla si trae < ${tabla.umbral_caida_volumen === '' || tabla.umbral_caida_volumen === undefined ? 50 : tabla.umbral_caida_volumen} % de Silver`}
                </Dato>
              )}
              {tabla.tipo_origen === 'SQLSERVER' && <Dato etiqueta="NOLOCK">{tabla.usar_nolock ? 'Sí' : 'No'}</Dato>}
              <Dato etiqueta="Incremental" mono>
                {esIncrementalArchivo(tabla)
                  ? `Archivos nuevos (solape ${tabla.solape ?? 0} min, hasta D-1)`
                  : tabla.columna_incremental
                    ? `${tabla.columna_incremental} (${tabla.tipo_incremental}, solape ${tabla.solape ?? 0}${tabla.tipo_incremental === 'fecha' ? ' min, hasta D-1' : ''})`
                    : 'No'}
              </Dato>
              <Dato etiqueta="Cómputo">{tabla.perfil_computo}</Dato>
              <Dato etiqueta="Bronze" mono ancho>
                {dest?.bronze ?? '—'}
              </Dato>
              <Dato etiqueta="Silver" mono ancho>
                {dest?.silver ?? '—'}
              </Dato>
            </dl>
          </Card>
        </div>

        <Horarios
          tablaId={tabla.id}
          horarios={horarios}
          puedeProd={esAdmin}
          habilitadaProd={!!hab?.activo}
          onCambio={cargar}
        />
      </div>

      <UsoSpark
        tabla={tabla}
        metricas={metricas}
        sugerencia={sugerencia}
        puedeAplicar={puedeEditar}
        onCambio={cargar}
      />

      <Card titulo="Historial de corridas" acciones={<BotonActualizar onActualizar={cargar} />}>
        {errorLog && <Aviso>No se pudo leer el log: {errorLog}</Aviso>}
        {!errorLog && ejecuciones.length === 0 && <p className="text-sm text-gray-400">Todavía no hay corridas.</p>}
        {ejecuciones.length > 0 && (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="py-2 pr-4">Inicio</th>
                  <th className="py-2 pr-4">Disparo</th>
                  <th className="py-2 pr-4">Bronze</th>
                  <th className="py-2 pr-4">Silver</th>
                  <th className="py-2 pr-4 text-right">Leídas</th>
                  <th className="py-2 pr-4 text-right">Insert.</th>
                  <th className="py-2 pr-4 text-right">Actual.</th>
                  <th className="py-2 pr-4 text-right">Borradas</th>
                  <th className="py-2 pr-4">Duración</th>
                  <th className="py-2">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {ejecuciones.map((e) => (
                  <tr key={e.idEjecucion} className="align-top">
                    <td className="py-2 pr-4 whitespace-nowrap">
                      {fmtFecha(e.inicio)}
                      {e.ambiente && configurados.length > 1 && (
                        <span className="ml-2">
                          <Badge tono={e.ambiente === 'PROD' ? 'azul' : 'gris'}>{e.ambiente}</Badge>
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-4 text-xs text-gray-600">{textoDisparo(e.disparo)}</td>
                    <td className="py-2 pr-4">{e.bronze ? <EstadoBadge estado={e.bronze.estado} /> : '—'}</td>
                    <td className="py-2 pr-4">{e.silver ? <EstadoBadge estado={e.silver.estado} /> : '—'}</td>
                    <td className="py-2 pr-4 text-right">{fmtNum(e.bronze?.leidos)}</td>
                    <td className="py-2 pr-4 text-right">{fmtNum(e.silver?.insertados)}</td>
                    <td className="py-2 pr-4 text-right">{fmtNum(e.silver?.actualizados)}</td>
                    <td className="py-2 pr-4 text-right">{fmtNum(e.silver?.borrados)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{fmtDuracion(e.inicio, e.fin)}</td>
                    <td className="max-w-md py-2 text-xs">
                      <DetalleEjecucion ejecucion={e} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

const NOMBRE_CAPA: Record<string, string> = { BRONZE: 'Bronze', SILVER: 'Silver' };

function DetalleEjecucion({ ejecucion: e }: { ejecucion: Ejecucion }) {
  const avisos = [...new Set(e.capas.flatMap((c: Corrida) => c.avisos))];
  return (
    <div className="space-y-1">
      {e.capas
        .filter((c) => c.mensajeError)
        .map((c) => (
          <TextoExpandible
            key={c.capa}
            className="text-red-700"
            texto={c.mensajeError ?? ''}
            prefijo={
              <span className="font-semibold">
                {NOMBRE_CAPA[c.capa] ?? c.capa}
                {c.codigoError ? ` · ${c.codigoError}` : ''}:{' '}
              </span>
            }
          />
        ))}
      {e.capas.some((c) => c.sinDatos) && <p className="text-gray-500">Sin datos nuevos.</p>}
      {e.silver?.diferencias !== undefined && (
        <p className={e.silver.diferencias === 0 ? 'text-emerald-700' : 'text-red-700'}>
          Reconciliación: {e.silver.diferencias} diferencias
        </p>
      )}
      {avisos.map((a) => (
        <p key={a} className="text-amber-800">
          {a}
        </p>
      ))}
    </div>
  );
}

const TONO_ACCION: Record<string, 'verde' | 'amarillo' | 'gris' | 'rojo'> = {
  SUBIR: 'rojo',
  BAJAR: 'amarillo',
  REVISAR: 'rojo',
  MANTENER: 'verde',
  SIN_DATOS: 'gris',
};
const TEXTO_ACCION: Record<string, string> = {
  SUBIR: 'Subir de perfil',
  BAJAR: 'Bajar de perfil',
  REVISAR: 'Revisar',
  MANTENER: 'Perfil adecuado',
  SIN_DATOS: 'Sin datos suficientes',
};
const fmt1 = (v?: number) => (v === undefined ? '—' : v.toLocaleString('es-AR', { maximumFractionDigits: 1 }));

function UsoSpark({
  tabla,
  metricas,
  sugerencia,
  puedeAplicar,
  onCambio,
}: {
  tabla: Tabla;
  metricas: MetricaSpark[];
  sugerencia?: PerfilSugerido;
  puedeAplicar: boolean;
  onCambio: () => Promise<unknown>;
}) {
  const selector = puedeAplicar && (
    <SelectorPerfil
      tablaId={tabla.id}
      actual={tabla.perfil_computo}
      sugerido={requiereCambio(sugerencia) ? sugerencia?.perfilSugerido : undefined}
      onAsignado={onCambio}
    />
  );
  return (
    <Card titulo="Uso de Spark">
      {sugerencia ? (
        <div className="mb-4 flex items-center justify-between gap-4 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Badge tono={TONO_ACCION[sugerencia.accion ?? 'SIN_DATOS']}>
                {TEXTO_ACCION[sugerencia.accion ?? 'SIN_DATOS']}
              </Badge>
              <span>
                Perfil actual <b>{tabla.perfil_computo}</b>
                {requiereCambio(sugerencia) && sugerencia.perfilSugerido !== tabla.perfil_computo && (
                  <>
                    {' '}
                    · sugerido <b>{sugerencia.perfilSugerido}</b>
                  </>
                )}
              </span>
            </div>
            <p className="mt-1 text-xs text-gray-600">{sugerencia.motivo}</p>
            <p className="mt-1 text-xs text-gray-400">
              Calculado {fmtFecha(sugerencia.actualizadoEn)} sobre {sugerencia.corridasEvaluadas ?? 0} corridas con el
              perfil {sugerencia.perfilActual}.
            </p>
          </div>
          {selector}
        </div>
      ) : (
        <div className="mb-4 flex items-center justify-between gap-4 text-sm">
          <p className="text-gray-400">
            Perfil actual <b className="text-gray-600">{tabla.perfil_computo}</b>. Todavía no hay sugerencia: se calcula
            cada noche con las corridas medidas.
          </p>
          {selector}
        </div>
      )}
      {metricas.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="py-2 pr-4">Corrida</th>
                <th className="py-2 pr-4">Perfil</th>
                <th className="py-2 pr-4 text-right">Filas</th>
                <th className="py-2 pr-4 text-right">Executors</th>
                <th className="py-2 pr-4 text-right" title="Memoria unificada pico sobre la disponible del executor">
                  Memoria pico
                </th>
                <th
                  className="py-2 pr-4 text-right"
                  title="Datos que Spark tuvo que bajar a disco por falta de memoria"
                >
                  Spill a disco
                </th>
                <th className="py-2 pr-4 text-right">CPU</th>
                <th className="py-2 pr-4 text-right">GC</th>
                <th className="py-2 text-right">Spark</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {metricas.map((m) => (
                <tr key={m.sparkAppId}>
                  <td className="py-2 pr-4 whitespace-nowrap">{fmtFecha(m.fecha)}</td>
                  <td className="py-2 pr-4">{m.perfilComputo ?? '—'}</td>
                  <td className="py-2 pr-4 text-right">{fmtNum(m.filasLeidas)}</td>
                  <td className="py-2 pr-4 text-right">
                    {m.nExecutors ?? '—'}
                    {m.coresPorExecutor ? ` × ${m.coresPorExecutor} vCores` : ''}
                  </td>
                  <td className="py-2 pr-4 text-right">
                    {m.memPicoPct === undefined ? '—' : `${fmt1(m.memPicoPct)} %`}
                  </td>
                  <td
                    className={`py-2 pr-4 text-right ${(m.spillDiscoMb ?? 0) > 0 ? 'font-semibold text-red-700' : ''}`}
                  >
                    {fmt1(m.spillDiscoMb)} MB
                  </td>
                  <td className="py-2 pr-4 text-right">{m.cpuPct === undefined ? '—' : `${fmt1(m.cpuPct)} %`}</td>
                  <td className="py-2 pr-4 text-right">{m.gcPct === undefined ? '—' : `${fmt1(m.gcPct)} %`}</td>
                  <td className="py-2 text-right whitespace-nowrap">{m.duracionSparkS ?? '—'} s</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Horarios({
  tablaId,
  horarios,
  puedeProd,
  habilitadaProd,
  onCambio,
}: {
  tablaId: string;
  horarios: Horario[];
  puedeProd: boolean;
  habilitadaProd: boolean;
  onCambio: () => Promise<unknown>;
}) {
  const [hora, setHora] = useState('07:00');
  const { conDev } = useAmbientes();
  const [error, setError] = useState<string | null>(null);
  const [programadas, setProgramadas] = useState<string[] | null>(null);
  const prod = horarios.filter((h) => h.ambiente === 'PROD');

  useEffect(() => {
    if (!puedeProd) return;
    obtenerProgramacion()
      .then(setProgramadas)
      .catch(() => setProgramadas(null));
  }, [puedeProd]);

  async function ejecutar(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      const m = mensajeError(err);
      setError(/unique|duplicate|UNIQUE/i.test(m) ? 'Ese horario ya existe.' : m);
      return;
    }
    try {
      setProgramadas(await sincronizarProgramacion());
    } catch (err) {
      setError(`El horario se guardó, pero no se pudo actualizar la programación de PROD: ${mensajeError(err)}`);
    }
    await onCambio();
  }

  return (
    <Card titulo="Horarios en PROD">
      {error && (
        <div className="mb-3">
          <Aviso>{error}</Aviso>
        </div>
      )}
      {prod.length === 0 ? (
        <p className="text-sm text-gray-400">Sin horarios</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {prod.map((h) => (
            <li
              key={h.id}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-200 py-0.5 pl-3 pr-1.5 font-mono text-sm"
            >
              {h.hora_minuto}
              {puedeProd && (
                <button
                  type="button"
                  title="Quitar horario"
                  className="rounded-full px-1 text-gray-400 hover:bg-red-50 hover:text-red-600"
                  onClick={() => void ejecutar(() => eliminarHorario(h.id))}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {puedeProd && (
        <div className="mt-3 flex flex-nowrap items-center gap-2">
          <SelectorHora valor={hora} onCambio={setHora} />
          <Boton
            variante="primario"
            disabled={!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)}
            onClick={() => void ejecutar(() => agregarHorario(tablaId, hora))}
          >
            Agregar
          </Boton>
        </div>
      )}
      <p className="mt-3 text-xs text-gray-500">
        Hora de Argentina. Solo PROD{conDev && '; en DEV las cargas se lanzan a mano'}.
        {!habilitadaProd && ' Se programan cuando la tabla se habilite en PROD.'}
      </p>
      {puedeProd && programadas && (
        <p className="mt-1 text-xs text-gray-500">
          Orquestador de PROD: {programadas.length ? programadas.join(', ') : 'sin horarios programados'}.
        </p>
      )}
    </Card>
  );
}

/** Par etiqueta / valor de la ficha de configuración. `ancho` ocupa las dos columnas (destinos). */
function Dato({
  etiqueta,
  mono,
  ancho,
  children,
}: {
  etiqueta: string;
  mono?: boolean;
  ancho?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`grid grid-cols-[7rem_minmax(0,1fr)] items-baseline gap-2 ${ancho ? 'sm:col-span-2' : ''}`}>
      <dt className="text-gray-500">{etiqueta}</dt>
      {/* overflow-wrap:anywhere corta solo si no entra (rutas sin espacios), no en cualquier letra. */}
      <dd className={`[overflow-wrap:anywhere] ${mono ? 'font-mono text-xs' : ''}`}>{children}</dd>
    </div>
  );
}

const HORAS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTOS = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

/** Hora en formato de 24 h ("HH:mm"), sin depender del idioma del navegador. */
function SelectorHora({ valor, onCambio }: { valor: string; onCambio: (v: string) => void }) {
  const [hh = '00', mm = '00'] = valor.split(':');
  return (
    <div className="flex items-center gap-1">
      <select
        aria-label="Hora"
        className={`${claseInputSinAncho} w-20`}
        value={hh}
        onChange={(e) => onCambio(`${e.target.value}:${mm}`)}
      >
        {HORAS.map((h) => (
          <option key={h}>{h}</option>
        ))}
      </select>
      <span className="font-semibold text-gray-500">:</span>
      <select
        aria-label="Minutos"
        className={`${claseInputSinAncho} w-20`}
        value={mm}
        onChange={(e) => onCambio(`${hh}:${e.target.value}`)}
      >
        {MINUTOS.map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
    </div>
  );
}
