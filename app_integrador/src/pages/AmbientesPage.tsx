import { useCallback, useEffect, useState } from 'react';

import { Confirmacion } from '@/components/Confirmacion';
import { TextoExpandible } from '@/components/TextoExpandible';
import { Aviso, Badge, Boton, Campo, Card, Cargando, EstadoBadge, claseInput } from '@/components/ui';
import { useToast } from '@/hooks/toast';
import { invalidarAmbientes } from '@/hooks/useAmbientes';
import { fmtFecha, fmtFechaCorta, mensajeError } from '@/lib/formato';
import {
  ejecutarIdentidad,
  estadoIdentidad,
  guardarAmbiente,
  listarAmbientes,
  type ConfigAmbiente,
  type DatosAmbiente,
} from '@/services/integrador';
import { AMBIENTES, type Ambiente } from '../../rayfin/data/dominios';

const VACIO: DatosAmbiente = {
  workspace_id: '',
  nombre_workspace: '',
  nombre_sp: '',
  kv_url: '',
  secreto_client_id: '',
  secreto_client_secret: '',
  secreto_tenant: '',
};
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KV_URL = /^https:\/\/[a-z0-9-]+\.vault\.azure\.net\/?$/i;
const SECRETO = /^[0-9a-zA-Z-]{1,127}$/;
const ESPERA_MS = 10_000;
/** Workspace donde está instalada la app: se propone para el primer ambiente (instalación en un solo workspace). */
const WORKSPACE_APP = String(import.meta.env.VITE_FABRIC_WORKSPACE_ID ?? '');

const tieneSp = (a?: ConfigAmbiente) => !!(a?.kv_url && a.secreto_client_id && a.secreto_client_secret);

/** Resumen que devuelve nb_int_identidad. */
interface Resultado {
  estado?: string;
  service_principal?: { object_id?: string; app_id?: string };
  rol_workspace?: string;
  pipelines?: number;
  conexiones?: Record<string, string>;
  programaciones?: number;
  programaciones_de_otro_duenio?: { item: string; duenio?: string; habilitada?: boolean }[];
  pipelines_republicados?: string[];
  programaciones_recreadas?: string[];
  avisos?: string[];
}

function leerResultado(texto?: string): Resultado | null {
  if (!texto) return null;
  try {
    return JSON.parse(texto) as Resultado;
  } catch {
    return null;
  }
}

export function AmbientesPage() {
  const toast = useToast();
  const [identidades, setIdentidades] = useState<ConfigAmbiente[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [edicion, setEdicion] = useState<{ ambiente: Ambiente; id?: string; datos: DatosAmbiente } | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [lanzando, setLanzando] = useState<Ambiente | null>(null);
  const [confirmarAplicar, setConfirmarAplicar] = useState<Ambiente | null>(null);

  const cargar = useCallback(async () => {
    try {
      setIdentidades(await listarAmbientes());
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const enCurso = identidades.filter((i) => i.ultimo_estado === 'EN_CURSO').map((i) => i.ambiente);
  const claveEnCurso = enCurso.join(',');

  // Mientras haya una verificación o aplicación en curso, se consulta su estado.
  useEffect(() => {
    if (!claveEnCurso) return;
    const t = window.setInterval(() => {
      void (async () => {
        for (const ambiente of claveEnCurso.split(',') as Ambiente[]) {
          try {
            const r = await estadoIdentidad(ambiente);
            if (r.estado === 'OK') toast('verde', `Identidad de ${ambiente}: terminó bien.`);
            if (r.estado === 'ERROR') toast('rojo', `Identidad de ${ambiente}: terminó con error.`);
            if (r.estado !== 'EN_CURSO') await cargar();
          } catch (err) {
            toast('rojo', mensajeError(err));
          }
        }
      })();
    }, ESPERA_MS);
    return () => window.clearInterval(t);
  }, [claveEnCurso, cargar, toast]);

  const d = edicion?.datos;
  const errores: Record<string, string> = {};
  if (d) {
    const v = (s?: string) => (s ?? '').trim();
    if (!GUID.test(v(d.workspace_id))) errores.workspace_id = 'Id del workspace (GUID), lo ves en la URL de Fabric.';
    const conSp = [d.kv_url, d.secreto_client_id, d.secreto_client_secret, d.secreto_tenant, d.nombre_sp].some((x) => v(x));
    if (conSp) {
      if (!KV_URL.test(v(d.kv_url))) errores.kv_url = 'URL del Key Vault, por ejemplo https://mi-kv.vault.azure.net/.';
      if (!SECRETO.test(v(d.secreto_client_id))) errores.secreto_client_id = 'Nombre del secreto (letras, números y guiones).';
      if (!SECRETO.test(v(d.secreto_client_secret))) errores.secreto_client_secret = 'Nombre del secreto (letras, números y guiones).';
      if (v(d.secreto_tenant) && !SECRETO.test(v(d.secreto_tenant))) {
        errores.secreto_tenant = 'Nombre del secreto (letras, números y guiones).';
      }
    }
  }

  const set = <K extends keyof DatosAmbiente>(k: K, v: DatosAmbiente[K]) =>
    setEdicion((e) => (e ? { ...e, datos: { ...e.datos, [k]: v } } : e));

  async function guardar() {
    if (!edicion || Object.keys(errores).length) return;
    setGuardando(true);
    setError(null);
    try {
      await guardarAmbiente(edicion.ambiente, edicion.datos, edicion.id);
      invalidarAmbientes();
      setEdicion(null);
      toast('verde', `${edicion.ambiente} guardado. Si cambiaste el service principal, verificalo y aplicalo.`);
      await cargar();
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setGuardando(false);
    }
  }

  async function lanzar(ambiente: Ambiente, modo: 'verificar' | 'aplicar') {
    setLanzando(ambiente);
    try {
      await ejecutarIdentidad(ambiente, modo);
      toast('verde', modo === 'aplicar' ? `Aplicando la identidad en ${ambiente}…` : `Verificando la identidad de ${ambiente}…`);
      await cargar();
    } catch (err) {
      toast('rojo', mensajeError(err));
    } finally {
      setLanzando(null);
      setConfirmarAplicar(null);
    }
  }

  if (cargando) return <Cargando />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-ink">Ambientes</h1>
        <p className="text-sm text-gray-500">
          Workspace donde está instalado el integrador en cada ambiente y service principal con el que corren sus
          pipelines. La app guarda el Key Vault y los nombres de los secretos, nunca sus valores. Las notebooks corren
          con la identidad del workspace.
        </p>
      </div>

      {error && <Aviso>{error}</Aviso>}

      {AMBIENTES.map((ambiente) => {
        const ident = identidades.find((i) => i.ambiente === ambiente);
        const editando = edicion?.ambiente === ambiente;
        const ocupado = ident?.ultimo_estado === 'EN_CURSO' || lanzando === ambiente;
        const resultado = ident?.ultimo_estado === 'OK' ? leerResultado(ident.ultimo_resultado) : null;
        return (
          <Card
            key={ambiente}
            titulo={ambiente}
            acciones={
              <div className="flex flex-nowrap items-center gap-2 [&_button]:px-2.5 [&_button]:py-1 [&_button]:text-xs">
                {tieneSp(ident) && !editando && (
                  <>
                    <Boton disabled={ocupado} onClick={() => void lanzar(ambiente, 'verificar')}>Verificar</Boton>
                    <Boton variante="primario" disabled={ocupado} onClick={() => setConfirmarAplicar(ambiente)}>Aplicar</Boton>
                  </>
                )}
                {!editando && (
                  <Boton
                    disabled={ocupado}
                    onClick={() =>
                      setEdicion({
                        ambiente,
                        id: ident?.id,
                        datos: ident
                          ? {
                              workspace_id: ident.workspace_id,
                              nombre_workspace: ident.nombre_workspace ?? '',
                              nombre_sp: ident.nombre_sp ?? '',
                              kv_url: ident.kv_url ?? '',
                              secreto_client_id: ident.secreto_client_id ?? '',
                              secreto_client_secret: ident.secreto_client_secret ?? '',
                              secreto_tenant: ident.secreto_tenant ?? '',
                            }
                          : { ...VACIO, workspace_id: identidades.length ? '' : WORKSPACE_APP },
                      })
                    }
                  >
                    {ident ? 'Editar' : 'Configurar'}
                  </Boton>
                )}
              </div>
            }
          >
            {editando && d ? (
              <div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Campo etiqueta="Workspace (id)" ayuda="Donde está instalado el integrador de este ambiente." error={errores.workspace_id}>
                    <input className={`${claseInput} font-mono`} value={d.workspace_id}
                      placeholder="00000000-0000-0000-0000-000000000000" onChange={(e) => set('workspace_id', e.target.value)} />
                  </Campo>
                  <Campo etiqueta="Nombre del workspace" ayuda="Solo para mostrar.">
                    <input className={claseInput} value={d.nombre_workspace ?? ''} onChange={(e) => set('nombre_workspace', e.target.value)} />
                  </Campo>
                  <Campo etiqueta="Service principal" ayuda="Nombre en Entra ID, solo para mostrar.">
                    <input className={claseInput} value={d.nombre_sp ?? ''} onChange={(e) => set('nombre_sp', e.target.value)} />
                  </Campo>
                  <Campo etiqueta="Key Vault" error={errores.kv_url}>
                    <input className={`${claseInput} font-mono`} value={d.kv_url ?? ''} placeholder="https://mi-kv.vault.azure.net/"
                      onChange={(e) => set('kv_url', e.target.value)} />
                  </Campo>
                  <Campo etiqueta="Secreto con el client id" error={errores.secreto_client_id}>
                    <input className={`${claseInput} font-mono`} value={d.secreto_client_id ?? ''}
                      onChange={(e) => set('secreto_client_id', e.target.value)} />
                  </Campo>
                  <Campo etiqueta="Secreto con el client secret" error={errores.secreto_client_secret}>
                    <input className={`${claseInput} font-mono`} value={d.secreto_client_secret ?? ''}
                      onChange={(e) => set('secreto_client_secret', e.target.value)} />
                  </Campo>
                  <Campo etiqueta="Secreto con el tenant (opcional)" ayuda="Vacío: el tenant del workspace." error={errores.secreto_tenant}>
                    <input className={`${claseInput} font-mono`} value={d.secreto_tenant ?? ''}
                      onChange={(e) => set('secreto_tenant', e.target.value)} />
                  </Campo>
                </div>
                <div className="mt-4 flex justify-end gap-2">
                  <Boton onClick={() => setEdicion(null)}>Cancelar</Boton>
                  <Boton variante="primario" disabled={guardando || Object.keys(errores).length > 0} onClick={() => void guardar()}>
                    {guardando ? 'Guardando…' : 'Guardar'}
                  </Boton>
                </div>
              </div>
            ) : !ident ? (
              <p className="text-sm text-gray-500">Sin configurar.</p>
            ) : (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                  <dt className="text-gray-500">Workspace</dt>
                  <dd className="truncate" title={ident.workspace_id}>
                    {ident.nombre_workspace || <span className="font-mono text-xs">{ident.workspace_id}</span>}
                  </dd>
                  <dt className="text-gray-500">Service principal</dt>
                  <dd className="truncate" title={ident.sp_object_id ? `Object id ${ident.sp_object_id}` : undefined}>
                    {tieneSp(ident) ? ident.nombre_sp || '—' : <span className="text-gray-400">sin configurar</span>}
                  </dd>
                  <dt className="text-gray-500">Key Vault</dt>
                  <dd className="break-all font-mono text-xs">{ident.kv_url || '—'}</dd>
                  <dt className="text-gray-500">Secretos</dt>
                  <dd className="break-all font-mono text-xs">
                    {[ident.secreto_client_id, ident.secreto_client_secret, ident.secreto_tenant].filter(Boolean).join(' · ') || '—'}
                  </dd>
                  <dt className="text-gray-500">Modificado</dt>
                  <dd className="truncate text-xs text-gray-500" title={fmtFecha(ident.modificado_en)}>
                    {ident.modificado_por} · {fmtFechaCorta(ident.modificado_en)}
                  </dd>
                </dl>
                <div className="min-w-0 space-y-2 text-sm">
                  <div className="flex items-center gap-2 whitespace-nowrap">
                    <span className="text-gray-500">Última acción</span>
                    {ident.ultima_accion ? (
                      <>
                        <Badge tono="gris">{ident.ultima_accion === 'aplicar' ? 'Aplicar' : 'Verificar'}</Badge>
                        <EstadoBadge estado={ident.ultimo_estado} />
                        <span className="truncate text-xs text-gray-500" title={`${ident.ultima_accion_por} · ${fmtFecha(ident.ultima_accion_en)}`}>
                          {fmtFechaCorta(ident.ultima_accion_en)}
                        </span>
                      </>
                    ) : (
                      <span className="text-gray-400">ninguna</span>
                    )}
                  </div>
                  {ident.ultimo_estado === 'ERROR' && ident.ultimo_resultado && (
                    <TextoExpandible texto={ident.ultimo_resultado} className="text-xs text-red-700" />
                  )}
                  {resultado && <DetalleResultado r={resultado} />}
                </div>
              </div>
            )}
          </Card>
        );
      })}

      {confirmarAplicar && (
        <Confirmacion
          titulo={`Aplicar la identidad en ${confirmarAplicar}`}
          textoConfirmar="Aplicar"
          ocupado={lanzando === confirmarAplicar}
          onConfirmar={() => void lanzar(confirmarAplicar, 'aplicar')}
          onCancelar={() => setConfirmarAplicar(null)}
        >
          <p>
            Se republican los pipelines <span className="font-mono">pl_int_*</span> y sus programaciones quedan a nombre del
            service principal. Desde ese momento todas las corridas usan esa identidad.
          </p>
          <p>
            Antes se verifica que el secreto sea válido y que el service principal tenga rol en el workspace y permiso
            <span className="font-semibold"> User</span> en todas las conexiones. Si falta algo, no se cambia nada.
          </p>
        </Confirmacion>
      )}
    </div>
  );
}

function DetalleResultado({ r }: { r: Resultado }) {
  const conexiones = Object.keys(r.conexiones ?? {});
  const ajenas = r.programaciones_de_otro_duenio ?? [];
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        <dt className="text-gray-500">Rol en workspace</dt>
        <dd>{r.rol_workspace ?? '—'}</dd>
        <dt className="text-gray-500">Conexiones OK</dt>
        <dd className="break-words">{conexiones.length ? conexiones.join(', ') : '—'}</dd>
        <dt className="text-gray-500">Pipelines</dt>
        <dd>
          {r.pipelines ?? 0}
          {r.pipelines_republicados && ` · ${r.pipelines_republicados.length} republicados`}
        </dd>
        <dt className="text-gray-500">Programaciones</dt>
        <dd>
          {r.programaciones ?? 0}
          {r.programaciones_recreadas?.length ? ` · ${r.programaciones_recreadas.length} recreadas` : ''}
        </dd>
      </dl>
      {ajenas.length > 0 && (
        <Aviso tono="amarillo">
          Programaciones a nombre de otra identidad: {ajenas.map((a) => a.item).join(', ')}. Corren con su dueño.
        </Aviso>
      )}
      {(r.avisos ?? []).map((a) => (
        <Aviso key={a} tono="amarillo">{a}</Aviso>
      ))}
    </div>
  );
}
