import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { SelectorPerfil } from '@/components/SelectorPerfil';
import { BotonActualizar } from '@/components/BotonActualizar';
import { TextoExpandible } from '@/components/TextoExpandible';
import { Aviso, Boton, Card, Cargando, EstadoBadge, claseInputSinAncho } from '@/components/ui';
import { useAuth } from '@/hooks/AuthContext';
import { leerAmbientes, useAmbientes } from '@/hooks/useAmbientes';
import { useEsAdmin } from '@/hooks/useEsAdmin';
import { fmtDuracion, fmtFecha, fmtNum, mensajeError } from '@/lib/formato';
import { HORAS_DESACTUALIZADA, MINUTOS_COLGADA } from '@/lib/listaTablas';
import { origenLegible } from '@/lib/reglas';
import { listarHabilitaciones, listarTablas, type Tabla } from '@/services/integrador';
import {
  agruparCorridas,
  eventosRecientes,
  perfilesSugeridos,
  requiereCambio,
  textoDisparo,
  type Corrida,
  type PerfilSugerido,
} from '@/services/monitoreo';

import type { Ambiente } from '../../rayfin/data/dominios';

const VENTANAS = [
  { horas: 24, etiqueta: 'Últimas 24 h' },
  { horas: 24 * 7, etiqueta: 'Últimos 7 días' },
  { horas: 24 * 30, etiqueta: 'Últimos 30 días' },
];

const PESTANAS = [
  { id: 'resumen', etiqueta: 'Resumen' },
  { id: 'corridas', etiqueta: 'Corridas' },
  { id: 'computo', etiqueta: 'Cómputo' },
] as const;
type Pestana = (typeof PESTANAS)[number]['id'];

export function MonitoreoPage() {
  const [horas, setHoras] = useState(24);
  const [params, setParams] = useSearchParams();
  const pestana: Pestana = PESTANAS.some((p) => p.id === params.get('vista'))
    ? (params.get('vista') as Pestana)
    : 'resumen';
  const { user } = useAuth();
  const esAdmin = useEsAdmin();
  const { base, configurados } = useAmbientes();
  /** Ambiente elegido en el selector (solo con DEV y PROD configurados); si no, el base. */
  const [elegido, setElegido] = useState<Ambiente | null>(null);
  const ambiente = elegido ?? base;
  /** Tablas habilitadas en PROD: en PROD son las que deberían tener cargas recientes. */
  const [habilitadas, setHabilitadas] = useState<Set<string>>(new Set());
  const [corridas, setCorridas] = useState<Corrida[]>([]);
  const [tablas, setTablas] = useState<Tabla[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actualizado, setActualizado] = useState<Date | null>(null);
  const [sugerencias, setSugerencias] = useState<PerfilSugerido[]>([]);

  /** Devuelve false si no se pudo leer el log (el botón Actualizar lo muestra como error). */
  const cargar = useCallback(async (): Promise<boolean> => {
    setError(null);
    let ok = true;
    try {
      const desde = new Date(Date.now() - Math.max(horas, HORAS_DESACTUALIZADA) * 3600 * 1000);
      const amb = elegido ?? (await leerAmbientes()).base;
      const [ev, t, h] = await Promise.all([
        eventosRecientes(amb, desde),
        listarTablas(),
        amb === 'PROD' ? listarHabilitaciones() : Promise.resolve(null),
      ]);
      setCorridas(agruparCorridas(ev));
      setTablas(t);
      setHabilitadas(new Set(h ? [...h].filter(([, x]) => x.activo).map(([k]) => k) : []));
      setActualizado(new Date());
    } catch (err) {
      setError(mensajeError(err));
      ok = false;
    } finally {
      setCargando(false);
    }
    try {
      const amb = elegido ?? (await leerAmbientes()).base;
      setSugerencias([...(await perfilesSugeridos(amb)).values()].filter(requiereCambio));
    } catch {
      setSugerencias([]);
    }
    return ok;
  }, [horas, elegido]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Nombre corto y estable (el destino origen.tabla); la ruta del origen queda en el tooltip.
  const nombre = useMemo(
    () => new Map(tablas.map((t) => [t.id, t.origen ? `${t.origen}.${t.nombre}` : origenLegible(t)])),
    [tablas],
  );
  const rutaOrigen = useMemo(() => new Map(tablas.map((t) => [t.id, origenLegible(t)])), [tablas]);

  const datos = useMemo(() => {
    const ahora = Date.now();
    const enVentana = corridas.filter((c) => (c.inicio?.getTime() ?? 0) >= ahora - horas * 3600 * 1000);
    // Mismo universo que la pestaña Corridas (todas las capas, en la ventana) para que los números coincidan.
    const ok = enVentana.filter((c) => c.estado === 'OK').length;
    const errores = enVentana.filter((c) => c.estado === 'ERROR');
    const enCurso = enVentana.filter((c) => c.estado === 'EN_CURSO').length;
    const colgadas = enVentana.filter(
      (c) => c.estado === 'EN_CURSO' && (c.inicio?.getTime() ?? ahora) < ahora - MINUTOS_COLGADA * 60 * 1000,
    );

    const ultimaSilver = new Map<string, Corrida>();
    for (const c of corridas) {
      if (c.capa === 'SILVER' && c.idTabla && !ultimaSilver.has(c.idTabla)) ultimaSilver.set(c.idTabla, c);
    }
    const conError = [...ultimaSilver.values()].filter((c) => c.estado === 'ERROR');
    const ultimoOk = new Map<string, Date>();
    for (const c of corridas) {
      if (c.capa === 'SILVER' && c.estado === 'OK' && c.idTabla && c.fin && !ultimoOk.has(c.idTabla)) {
        ultimoOk.set(c.idTabla, c.fin);
      }
    }
    const debeCargar = (t: Tabla) => (ambiente === 'PROD' ? habilitadas.has(t.id) : t.activo_dev);
    const desactualizadas = tablas.filter((t) => debeCargar(t) && !ultimoOk.has(t.id));
    const avisos = enVentana.filter((c) => c.avisos.length > 0);
    const duraciones = (['BRONZE', 'SILVER', 'ORQUESTACION'] as const).map((capa) => {
      const ds = enVentana
        .filter((c) => c.capa === capa && c.inicio && c.fin)
        .map((c) => (c.fin!.getTime() - c.inicio!.getTime()) / 1000);
      return {
        capa,
        n: ds.length,
        prom: ds.length ? Math.round(ds.reduce((a, b) => a + b, 0) / ds.length) : null,
        max: ds.length ? Math.round(Math.max(...ds)) : null,
      };
    });
    return {
      ok,
      errores,
      colgadas,
      enCurso,
      conError,
      desactualizadas,
      avisos,
      duraciones,
      enVentana,
    };
  }, [corridas, tablas, horas, ambiente, habilitadas]);

  if (cargando) return <Cargando />;

  /** Las tarjetas llevan a la pestaña que explica el número (Corridas filtradas por estado, o Resumen). */
  const kpi = (titulo: string, valor: number, tono: string, estado?: 'OK' | 'ERROR' | 'EN_CURSO') => (
    <button
      type="button"
      title={estado ? 'Ver estas corridas' : 'Ver el resumen'}
      onClick={() => setParams(estado ? { vista: 'corridas', estado } : {}, { replace: true })}
      className="rounded-xl border border-gray-200 bg-white p-4 text-left shadow-sm transition-colors hover:border-gray-300 hover:bg-gray-50"
    >
      <p className="text-xs font-medium uppercase text-gray-500">{titulo}</p>
      <p className={`mt-1 text-2xl font-semibold ${tono}`}>{valor}</p>
    </button>
  );
  const enlaceTabla = (id?: string) =>
    id ? (
      <Link className="break-all text-brand-700 hover:underline" to={`/tablas/${id}`} title={rutaOrigen.get(id)}>
        {nombre.get(id) ?? id}
      </Link>
    ) : (
      '—'
    );
  // Los avisos de orquestación traen ids de tabla: se muestran con su nombre.
  const conNombres = (texto: string) =>
    texto.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => {
      const t = tablas.find((x) => x.id.toLowerCase() === id.toLowerCase());
      return t ? (t.origen ? `${t.origen}.${t.nombre}` : t.nombre) : id;
    });
  const tablaPorId = new Map(tablas.map((t) => [t.id.toLowerCase(), t]));
  const puedeEditar = (idTabla: string) => esAdmin || tablaPorId.get(idTabla.toLowerCase())?.owner_id === user?.id;
  // Una sugerencia calculada con otro perfil quedó vieja (ya se asignó uno nuevo): se recalcula a la noche.
  const pendientesPerfil = sugerencias.filter(
    (s) => tablaPorId.get(s.idTabla.toLowerCase())?.perfil_computo === s.perfilActual,
  );
  const nombreCorrida = (c: Corrida) =>
    c.capa === 'ORQUESTACION' ? 'Orquestación' : c.capa === 'MANTENIMIENTO' ? 'Mantenimiento' : enlaceTabla(c.idTabla);

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-xl font-semibold text-ink">Monitoreo</h1>
          <p className="text-sm text-gray-500">Log del integrador en {ambiente} · actualizado {fmtFecha(actualizado)}</p>
        </div>
        <div className="flex flex-nowrap gap-2">
          {configurados.length > 1 && (
            <div className="mr-2 flex flex-nowrap gap-1">
              {configurados.map((a) => (
                <Boton key={a} variante={a === ambiente ? 'primario' : 'secundario'} onClick={() => setElegido(a)}>
                  {a}
                </Boton>
              ))}
            </div>
          )}
          {VENTANAS.map((v) => (
            <Boton
              key={v.horas}
              variante={v.horas === horas ? 'primario' : 'secundario'}
              onClick={() => setHoras(v.horas)}
            >
              {v.etiqueta}
            </Boton>
          ))}
          <BotonActualizar onActualizar={cargar} />
        </div>
      </div>

      {error && <Aviso>{error}</Aviso>}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
        {kpi('Corridas OK', datos.ok, 'text-emerald-700', 'OK')}
        {kpi('Corridas con error', datos.errores.length, 'text-red-700', 'ERROR')}
        {kpi('En curso', datos.enCurso, 'text-sky-700', 'EN_CURSO')}
        {kpi(`De ellas colgadas (> ${MINUTOS_COLGADA} min)`, datos.colgadas.length, 'text-amber-700', 'EN_CURSO')}
        {kpi('Avisos', datos.avisos.length, 'text-amber-700')}
      </div>

      <nav className="flex gap-1 border-b border-gray-200">
        {PESTANAS.map((p) => {
          const pendientes =
            p.id === 'resumen'
              ? datos.conError.length + datos.desactualizadas.length + datos.colgadas.length + datos.avisos.length
              : p.id === 'corridas'
                ? datos.enVentana.length
                : pendientesPerfil.length;
          const activa = p.id === pestana;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() =>
                setParams(p.id === 'resumen' ? {} : { vista: p.id }, {
                  replace: true,
                })
              }
              className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
                activa ? 'border-brand-600 text-brand-700' : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              {p.etiqueta}
              {pendientes > 0 && (
                <span
                  className={`ml-2 rounded-full px-2 py-0.5 text-xs ${
                    p.id === 'corridas' ? 'bg-gray-100 text-gray-600' : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {pendientes}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {pestana === 'resumen' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card titulo="Tablas con error en su última carga">
            {datos.conError.length === 0 ? (
              <p className="text-sm text-gray-400">Ninguna.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {datos.conError.map((c) => (
                  <li key={c.idEjecucion}>
                    <div className="flex items-center justify-between">
                      {enlaceTabla(c.idTabla)}
                      <span className="text-xs text-gray-500">{fmtFecha(c.fin ?? c.inicio)}</span>
                    </div>
                    <TextoExpandible
                      className="text-xs text-red-700"
                      texto={c.mensajeError ?? ''}
                      prefijo={c.codigoError && <b>{c.codigoError}: </b>}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card titulo={`Tablas activas sin carga OK en ${HORAS_DESACTUALIZADA} h`}>
            {datos.desactualizadas.length === 0 ? (
              <p className="text-sm text-gray-400">Ninguna.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {datos.desactualizadas.map((t) => (
                  <li key={t.id} className="flex justify-between">
                    {enlaceTabla(t.id)}
                    <span className="text-xs text-gray-500">{t.proyecto}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card titulo="Corridas colgadas">
            {datos.colgadas.length === 0 ? (
              <p className="text-sm text-gray-400">Ninguna.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {datos.colgadas.map((c) => (
                  <li key={`${c.idEjecucion}-${c.capa}`} className="flex justify-between">
                    <span>
                      {c.capa === 'ORQUESTACION'
                        ? 'Orquestación'
                        : c.capa === 'MANTENIMIENTO'
                          ? 'Mantenimiento'
                          : enlaceTabla(c.idTabla)}{' '}
                      · {c.capa}
                    </span>
                    <span className="text-xs text-gray-500">desde {fmtFecha(c.inicio)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card titulo="Avisos">
            {datos.avisos.length === 0 ? (
              <p className="text-sm text-gray-400">Ninguno.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {datos.avisos.map((c) => (
                  <li key={`${c.idEjecucion}-${c.capa}`} className="min-w-0">
                    {nombreCorrida(c)} <span className="text-xs text-gray-500">{fmtFecha(c.inicio)}</span>
                    {c.avisos.map((a) => (
                      <TextoExpandible key={a} texto={conNombres(a)} className="text-xs text-amber-800" />
                    ))}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      {pestana === 'computo' && (
        <>
          <Card titulo="Perfil de cómputo sugerido">
            {pendientesPerfil.length === 0 ? (
              <p className="text-sm text-gray-400">
                Ninguna tabla con cambio sugerido. Se calcula cada noche a partir del uso real de Spark.
              </p>
            ) : (
              <ul className="divide-y divide-gray-100 text-sm">
                {pendientesPerfil.map((s) => (
                  <li key={s.idTabla} className="flex items-center gap-4 py-2">
                    <div className="min-w-0 flex-1">
                      {enlaceTabla(s.idTabla)}
                      <p className="truncate text-xs text-gray-500" title={s.motivo}>
                        {s.motivo}
                      </p>
                    </div>
                    <span className="whitespace-nowrap text-xs text-gray-600">
                      {s.perfilActual} → <b>{s.perfilSugerido}</b> {s.accion === 'REVISAR' && '(revisar)'}
                    </span>
                    {puedeEditar(s.idTabla) && (
                      <SelectorPerfil
                        tablaId={tablaPorId.get(s.idTabla.toLowerCase())?.id ?? s.idTabla}
                        actual={
                          (tablaPorId.get(s.idTabla.toLowerCase())?.perfil_computo ??
                            s.perfilActual) as Tabla['perfil_computo']
                        }
                        sugerido={s.perfilSugerido}
                        onAsignado={cargar}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card titulo="Duración por capa">
            <table className="min-w-full text-sm">
              <thead className="text-left text-xs font-semibold uppercase text-gray-500">
                <tr>
                  <th className="py-1 pr-6">Capa</th>
                  <th className="py-1 pr-6 text-right">Corridas</th>
                  <th className="py-1 pr-6 text-right">Promedio</th>
                  <th className="py-1 text-right">Máxima</th>
                </tr>
              </thead>
              <tbody>
                {datos.duraciones.map((d) => (
                  <tr key={d.capa}>
                    <td className="py-1 pr-6">{d.capa}</td>
                    <td className="py-1 pr-6 text-right">{d.n}</td>
                    <td className="py-1 pr-6 text-right">
                      {d.prom === null ? '—' : fmtDuracion(new Date(0), new Date(d.prom * 1000))}
                    </td>
                    <td className="py-1 text-right">
                      {d.max === null ? '—' : fmtDuracion(new Date(0), new Date(d.max * 1000))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      {pestana === 'corridas' && (
        <CorridasEnVentana corridas={datos.enVentana} nombre={(c) => nombreCorrida(c)} textoAviso={conNombres} />
      )}
    </div>
  );
}

const FILTROS_ESTADO = [
  { valor: 'TODAS', etiqueta: 'Todas' },
  { valor: 'OK', etiqueta: 'OK' },
  { valor: 'ERROR', etiqueta: 'Con error' },
  { valor: 'EN_CURSO', etiqueta: 'En curso' },
] as const;
const CAPAS = ['TODAS', 'BRONZE', 'SILVER', 'ORQUESTACION', 'MANTENIMIENTO'] as const;
const POR_PAGINA = 50;

type FiltroEstado = (typeof FILTROS_ESTADO)[number]['valor'];
type Capa = (typeof CAPAS)[number];

function CorridasEnVentana({
  corridas,
  nombre,
  textoAviso,
}: {
  corridas: Corrida[];
  nombre: (c: Corrida) => ReactNode;
  textoAviso: (texto: string) => string;
}) {
  // Los filtros viven en la URL (?vista=corridas&estado=ERROR&capa=SILVER) para poder enlazarlos.
  const [params, setParams] = useSearchParams();
  const estado: FiltroEstado = FILTROS_ESTADO.some((f) => f.valor === params.get('estado'))
    ? (params.get('estado') as FiltroEstado)
    : 'TODAS';
  const capa: Capa = CAPAS.includes(params.get('capa') as Capa) ? (params.get('capa') as Capa) : 'TODAS';
  const [mostrar, setMostrar] = useState(POR_PAGINA);

  const cambiarFiltro = (clave: 'estado' | 'capa', valor: string) => {
    setParams(
      (prev) => {
        const n = new URLSearchParams(prev);
        if (valor === 'TODAS') n.delete(clave);
        else n.set(clave, valor);
        return n;
      },
      { replace: true },
    );
    setMostrar(POR_PAGINA);
  };

  const filtradas = corridas.filter(
    (c) => (estado === 'TODAS' || c.estado === estado) && (capa === 'TODAS' || c.capa === capa),
  );
  // Los contadores respetan la capa elegida.
  const deLaCapa = capa === 'TODAS' ? corridas : corridas.filter((c) => c.capa === capa);
  const cuenta = (v: string) => (v === 'TODAS' ? deLaCapa.length : deLaCapa.filter((c) => c.estado === v).length);

  return (
    <Card titulo="Corridas en la ventana">
      <div className="mb-3 flex flex-nowrap items-center gap-2">
        {FILTROS_ESTADO.map((f) => (
          <Boton
            key={f.valor}
            variante={estado === f.valor ? 'primario' : 'secundario'}
            onClick={() => cambiarFiltro('estado', f.valor)}
          >
            {f.etiqueta} ({cuenta(f.valor)})
          </Boton>
        ))}
        <select
          className={`${claseInputSinAncho} ml-auto w-48 shrink-0`}
          value={capa}
          onChange={(e) => cambiarFiltro('capa', e.target.value)}
        >
          {CAPAS.map((c) => (
            <option key={c} value={c}>
              {c === 'TODAS' ? 'Todas las capas' : c}
            </option>
          ))}
        </select>
      </div>
      {filtradas.length === 0 ? (
        <p className="text-sm text-gray-400">Ninguna.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="py-2 pr-4">Inicio</th>
                <th className="py-2 pr-4">Tabla / proceso</th>
                <th className="py-2 pr-4">Capa</th>
                <th className="py-2 pr-4">Estado</th>
                <th className="py-2 pr-4">Disparo</th>
                <th className="py-2 pr-4 text-right">Leídas</th>
                <th className="py-2 pr-4 text-right">Insert.</th>
                <th className="py-2 pr-4 text-right">Actual.</th>
                <th className="py-2 pr-4">Duración</th>
                <th className="py-2">Detalle</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {filtradas.slice(0, mostrar).map((c) => (
                <tr key={`${c.idEjecucion}-${c.capa}`} className="align-top">
                  <td className="py-2 pr-4 whitespace-nowrap">{fmtFecha(c.inicio)}</td>
                  <td className="py-2 pr-4">{nombre(c)}</td>
                  <td className="py-2 pr-4">{c.capa}</td>
                  <td className="py-2 pr-4">
                    <EstadoBadge estado={c.estado} />
                  </td>
                  <td className="py-2 pr-4 text-xs text-gray-600">{textoDisparo(c.disparo)}</td>
                  <td className="py-2 pr-4 text-right">{fmtNum(c.leidos)}</td>
                  <td className="py-2 pr-4 text-right">{fmtNum(c.insertados)}</td>
                  <td className="py-2 pr-4 text-right">{fmtNum(c.actualizados)}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{fmtDuracion(c.inicio, c.fin)}</td>
                  <td className="max-w-md py-2 text-xs">
                    {c.mensajeError && (
                      <TextoExpandible
                        className="text-red-700"
                        texto={c.mensajeError}
                        prefijo={c.codigoError && <span className="font-semibold">{c.codigoError}: </span>}
                      />
                    )}
                    {c.modoLectura && <p className="text-gray-500">Lectura {c.modoLectura}</p>}
                    {c.sinDatos && <p className="text-gray-500">Sin datos nuevos.</p>}
                    {c.diferencias !== undefined && (
                      <p className={c.diferencias === 0 ? 'text-emerald-700' : 'text-red-700'}>
                        Reconciliación: {c.diferencias} diferencias
                      </p>
                    )}
                    {c.avisos.map((a) => (
                      <TextoExpandible key={a} texto={textoAviso(a)} className="text-amber-800" />
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtradas.length > mostrar && (
            <div className="mt-3 text-center">
              <Boton onClick={() => setMostrar((m) => m + POR_PAGINA)}>
                Ver más ({filtradas.length - mostrar} restantes)
              </Boton>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
