import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { AccionesTabla } from '@/components/AccionesTabla';
import { Aviso, Badge, Boton, Cargando, EstadoBadge, claseInputSinAncho } from '@/components/ui';
import { useAuth } from '@/hooks/AuthContext';
import { leerAmbientes, useAmbientes } from '@/hooks/useAmbientes';
import { useAlTerminarCarga, useEnCurso } from '@/hooks/cargas';
import { fmtFecha, fmtFechaCorta, mensajeError } from '@/lib/formato';
import {
  FILTROS_TABLAS,
  ORDENES_TABLAS,
  coincideBusqueda,
  contarFiltros,
  cumpleFiltro,
  estadosDelLog,
  ordenarTablas,
  paginar,
  type Direccion,
  type EstadoCargaTabla,
  type FiltroTablas,
  type OrdenTablas,
} from '@/lib/listaTablas';
import { destinos, origenLegible, ubicacionOrigen } from '@/lib/reglas';
import {
  listarHabilitaciones,
  listarOrigenes,
  listarTablas,
  type Habilitacion,
  type SistemaOrigen,
  type Tabla,
} from '@/services/integrador';
import { agruparCorridas, agruparEjecuciones, eventosRecientes, type Ejecucion } from '@/services/monitoreo';

const DIAS_ESTADO = 14;
const POR_PAGINA = 25;

export function TablasPage() {
  const { user } = useAuth();
  const estaEnCurso = useEnCurso();
  const { conDev } = useAmbientes();
  const [params, setParams] = useSearchParams();
  const [tablas, setTablas] = useState<Tabla[]>([]);
  const [habilitaciones, setHabilitaciones] = useState<Map<string, Habilitacion>>(new Map());
  const [origenes, setOrigenes] = useState<SistemaOrigen[]>([]);
  const [log, setLog] = useState<Map<string, { ultima: Ejecucion; ultimoOk: Date | null }>>(new Map());
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorLog, setErrorLog] = useState<string | null>(null);

  const busqueda = params.get('q') ?? '';
  const filtro: FiltroTablas = FILTROS_TABLAS.some((f) => f.id === params.get('filtro'))
    ? (params.get('filtro') as FiltroTablas)
    : 'todas';
  const origen = params.get('origen') ?? '';
  const soloMias = params.get('mias') === '1';
  const orden: OrdenTablas | null = ORDENES_TABLAS.includes(params.get('orden') as OrdenTablas)
    ? (params.get('orden') as OrdenTablas)
    : null;
  const dir: Direccion = params.get('dir') === 'desc' ? 'desc' : 'asc';
  const pagina = Number(params.get('pagina') ?? '1');

  /** Cambia parámetros de la URL; salvo que se cambie la página, vuelve a la primera. */
  const actualizar = useCallback(
    (cambios: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const n = new URLSearchParams(prev);
          if (!('pagina' in cambios)) n.delete('pagina');
          for (const [k, v] of Object.entries(cambios)) {
            if (v === null || v === '') n.delete(k);
            else n.set(k, v);
          }
          return n;
        },
        { replace: true },
      ),
    [setParams],
  );

  // El estado de las cargas viene del log; si falla, la lista igual se muestra.
  const cargarEstado = useCallback(async () => {
    try {
      const desde = new Date(Date.now() - DIAS_ESTADO * 24 * 3600 * 1000);
      const corridas = agruparCorridas(await eventosRecientes((await leerAmbientes()).base, desde)).filter(
        (c) => c.idTabla && (c.capa === 'BRONZE' || c.capa === 'SILVER'),
      );
      setLog(estadosDelLog(agruparEjecuciones(corridas)));
      setErrorLog(null);
    } catch (err) {
      setErrorLog(`No se pudo leer el estado de las cargas: ${mensajeError(err)}`);
    }
  }, []);

  const cargar = useCallback(async () => {
    setError(null);
    try {
      const [t, h] = await Promise.all([listarTablas(), listarHabilitaciones()]);
      setTablas(t);
      setHabilitaciones(h);
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setCargando(false);
    }
    await cargarEstado();
  }, [cargarEstado]);

  useEffect(() => {
    void cargar();
    listarOrigenes()
      .then(setOrigenes)
      .catch(() => setOrigenes([]));
  }, [cargar]);

  useAlTerminarCarga(() => void cargarEstado());

  const estado = useCallback(
    (t: Tabla): EstadoCargaTabla => {
      const l = log.get(t.id.toLowerCase());
      return { ultima: l?.ultima, ultimoOk: l?.ultimoOk, enCurso: estaEnCurso(t.id, l?.ultima) };
    },
    [log, estaEnCurso],
  );

  const opcionesOrigen = useMemo(() => {
    const nombres = new Map(origenes.map((o) => [o.abreviatura, o.nombre]));
    const usados = new Set(tablas.map((t) => t.origen).filter((o): o is string => !!o));
    return [...new Set([...usados, ...origenes.filter((o) => o.activo).map((o) => o.abreviatura)])]
      .sort()
      .map((a) => ({ valor: a, etiqueta: nombres.has(a) ? `${a} — ${nombres.get(a)}` : a }));
  }, [origenes, tablas]);

  const { cuentas, pag } = useMemo(() => {
    const ahora = Date.now();
    const base = tablas.filter(
      (t) =>
        (!soloMias || t.owner_id === user?.id) && (!origen || t.origen === origen) && coincideBusqueda(t, busqueda),
    );
    const filtradas = base.filter((t) => cumpleFiltro(filtro, t, estado(t), ahora));
    const ordenadas = orden ? ordenarTablas(filtradas, estado, orden, dir) : filtradas;
    return { cuentas: contarFiltros(base, estado, ahora), pag: paginar(ordenadas, pagina, POR_PAGINA) };
  }, [tablas, soloMias, user, origen, busqueda, filtro, estado, orden, dir, pagina]);

  if (cargando) return <Cargando />;

  const encabezadoOrdenable = (campo: OrdenTablas, titulo: string) => {
    const activo = orden === campo;
    return (
      <th className="px-4 py-3" aria-sort={activo ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button
          type="button"
          className="inline-flex items-center gap-1 uppercase tracking-wide hover:text-gray-700"
          onClick={() => actualizar({ orden: campo, dir: activo && dir === 'asc' ? 'desc' : 'asc' })}
        >
          {titulo}
          <span className={activo ? 'text-gray-700' : 'text-gray-300'}>{activo ? (dir === 'asc' ? '▲' : '▼') : '↕'}</span>
        </button>
      </th>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-ink">Tablas</h1>
          <p className="text-sm text-gray-500">Tablas registradas en el integrador y estado de su última carga.</p>
        </div>
        <Link to="/tablas/nueva">
          <Boton variante="primario">Nueva tabla</Boton>
        </Link>
      </div>

      {error && <Aviso>{error}</Aviso>}
      {errorLog && <Aviso tono="amarillo">{errorLog}</Aviso>}

      <div className="space-y-3">
        <div className="flex flex-nowrap items-center gap-3">
          <input
            className={`${claseInputSinAncho} min-w-[16rem] max-w-sm flex-1`}
            placeholder="Buscar por origen, proyecto o tabla"
            value={busqueda}
            onChange={(e) => actualizar({ q: e.target.value })}
          />
          <select
            className={`${claseInputSinAncho} w-64 shrink-0`}
            value={origen}
            onChange={(e) => actualizar({ origen: e.target.value })}
            aria-label="Filtrar por origen"
          >
            <option value="">Todos los orígenes</option>
            {opcionesOrigen.map((o) => (
              <option key={o.valor} value={o.valor}>
                {o.etiqueta}
              </option>
            ))}
          </select>
          <label className="flex shrink-0 items-center gap-2 whitespace-nowrap text-sm text-gray-600">
            <input type="checkbox" checked={soloMias} onChange={(e) => actualizar({ mias: e.target.checked ? '1' : null })} />
            Solo las mías
          </label>
        </div>
        <div className="flex flex-nowrap gap-2 overflow-x-auto">
          {FILTROS_TABLAS.filter((f) => conDev || f.id !== 'pausadas').map((f) => {
            const activo = filtro === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={activo}
                onClick={() => actualizar({ filtro: f.id === 'todas' ? null : f.id })}
                className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset transition-colors ${
                  activo ? 'bg-ink text-white ring-ink' : 'bg-white text-gray-600 ring-gray-300 hover:bg-gray-50'
                }`}
              >
                {f.etiqueta} <span className={activo ? 'text-white/80' : 'text-gray-400'}>{cuentas[f.id]}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-gray-200 text-sm">
          <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              {encabezadoOrdenable('origen', 'Origen')}
              {encabezadoOrdenable('destino', 'Destino Silver')}
              <th className="px-4 py-3">Carga</th>
              {conDev && <th className="px-4 py-3">DEV</th>}
              {encabezadoOrdenable('ultima', 'Última carga')}
              <th className="px-4 py-3">PROD</th>
              <th className="px-4 py-3 text-right">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {pag.total === 0 && (
              <tr>
                <td colSpan={conDev ? 7 : 6} className="px-4 py-10 text-center text-gray-400">
                  No hay tablas para mostrar.
                </td>
              </tr>
            )}
            {pag.items.map((t) => {
              const hab = habilitaciones.get(t.id);
              const e = estado(t);
              const ultima = e.ultima;
              // Si la carga en curso todavía no figura en el log, la fecha de la anterior confunde.
              const mostrarFecha = ultima && (!e.enCurso || ultima.estado === 'EN_CURSO');
              return (
                <tr key={t.id} className="align-top">
                  <td className="px-4 py-3 break-all">
                    <Link to={`/tablas/${t.id}`} className="font-medium text-brand-700 hover:underline">
                      {origenLegible(t)}
                    </Link>
                    <div className="break-normal text-xs text-gray-500">
                      {t.proyecto} · {ubicacionOrigen(t)} · {t.conector}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-gray-700" title={destinos(t)?.silver}>
                    {destinos(t)?.silver.replace(/^lh_silver\./, '') ?? (
                      <span className="font-sans text-amber-700">Falta el origen</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tono="gris">{t.tipo_carga}</Badge>
                  </td>
                  {conDev && (
                    <td className="px-4 py-3">
                      {t.activo_dev ? <Badge tono="verde">Activa</Badge> : <Badge tono="amarillo">Pausada</Badge>}
                    </td>
                  )}
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 whitespace-nowrap">
                      <EstadoBadge estado={e.enCurso ? 'EN_CURSO' : ultima?.estado} />
                      {mostrarFecha && (
                        <span className="text-xs text-gray-500" title={fmtFecha(ultima.fin ?? ultima.inicio)}>
                          {fmtFechaCorta(ultima.fin ?? ultima.inicio)}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {hab?.activo ? <Badge tono="verde">Habilitada</Badge> : <Badge tono="gris">No</Badge>}
                  </td>
                  <td className="px-4 py-3">
                    <AccionesTabla tabla={t} hab={hab} enCurso={e.enCurso} compacto onCambio={cargar} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pag.total > 0 && (
        <div className="flex items-center justify-end gap-3 text-sm text-gray-600">
          <span>
            {pag.desde}–{pag.hasta} de {pag.total}
          </span>
          <Boton disabled={pag.pagina <= 1} onClick={() => actualizar({ pagina: pag.pagina > 2 ? String(pag.pagina - 1) : null })}>
            Anterior
          </Boton>
          <Boton disabled={pag.pagina >= pag.paginas} onClick={() => actualizar({ pagina: String(pag.pagina + 1) })}>
            Siguiente
          </Boton>
        </div>
      )}
    </div>
  );
}
