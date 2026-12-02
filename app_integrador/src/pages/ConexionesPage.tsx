import { useCallback, useEffect, useState } from 'react';

import { AMBIENTES, NOMBRE_TIPO_ORIGEN, TIPOS_ORIGEN, TIPOS_ORIGEN_KEY_VAULT } from '../../rayfin/data/dominios';
import { Aviso, Badge, Boton, Campo, Card, Cargando, claseInput } from '@/components/ui';
import { useAmbientes } from '@/hooks/useAmbientes';
import { fmtFecha, mensajeError } from '@/lib/formato';
import { guardarConexion, listarConexiones, type Conexion, type DatosConexion } from '@/services/integrador';

const VACIA: DatosConexion = {
  nombre_conexion: '',
  ambiente: 'DEV',
  id_conexion_fabric: '',
  tipo_origen: 'SQLSERVER',
  kv_url: '',
  secreto_client_id: '',
  secreto_client_secret: '',
  secreto_tenant: '',
  descripcion: '',
  activo: true,
};
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const KV_URL = /^https:\/\/[a-z0-9-]+\.vault\.azure\.net\/?$/i;
const NOMBRE_SECRETO = /^[0-9a-zA-Z-]{1,127}$/;

export function ConexionesPage() {
  const { base } = useAmbientes();
  const [conexiones, setConexiones] = useState<Conexion[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [edicion, setEdicion] = useState<{ id?: string; datos: DatosConexion } | null>(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setConexiones(await listarConexiones());
    } catch (err) {
      setError(mensajeError(err));
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const d = edicion?.datos;
  const conKeyVault = !!d && TIPOS_ORIGEN_KEY_VAULT.includes(d.tipo_origen);
  const errores: Record<string, string> = {};
  if (d) {
    if (!d.nombre_conexion.trim()) errores.nombre_conexion = 'El nombre es obligatorio.';
    if (conKeyVault) {
      if (!KV_URL.test(d.kv_url?.trim() ?? '')) errores.kv_url = 'Debe ser la URL del Key Vault, por ejemplo https://mi-kv.vault.azure.net/.';
      for (const k of ['secreto_client_id', 'secreto_client_secret', 'secreto_tenant'] as const) {
        if (!NOMBRE_SECRETO.test(d[k]?.trim() ?? '')) errores[k] = 'Nombre del secreto en Key Vault (letras, números y guiones).';
      }
    } else if (!GUID.test(d.id_conexion_fabric.trim())) {
      errores.id_conexion_fabric = 'Debe ser el GUID de la conexión de Fabric.';
    }
  }

  async function guardar() {
    if (!edicion || Object.keys(errores).length) return;
    setGuardando(true);
    setError(null);
    try {
      await guardarConexion(edicion.datos, edicion.id);
      setEdicion(null);
      await cargar();
    } catch (err) {
      const m = mensajeError(err);
      setError(/unique|duplicate|UNIQUE/i.test(m) ? 'Ya existe esa conexión en ese ambiente.' : m);
    } finally {
      setGuardando(false);
    }
  }

  const set = <K extends keyof DatosConexion>(k: K, v: DatosConexion[K]) =>
    setEdicion((e) => (e ? { ...e, datos: { ...e.datos, [k]: v } } : e));

  if (cargando) return <Cargando />;

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-xl font-semibold text-ink">Conexiones</h1>
          <p className="text-sm text-gray-500">
            Nombre lógico que usan las tablas → conexión de Fabric de cada ambiente. Las credenciales se administran en Fabric.
          </p>
        </div>
        <Boton variante="primario" onClick={() => setEdicion({ datos: { ...VACIA, ambiente: base } })}>Nueva conexión</Boton>
      </div>

      {error && <Aviso>{error}</Aviso>}

      {edicion && d && (
        <Card titulo={edicion.id ? 'Editar conexión' : 'Nueva conexión'}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Campo etiqueta="Nombre lógico" ayuda="El mismo en DEV y en PROD." error={errores.nombre_conexion}>
              <input className={claseInput} value={d.nombre_conexion} disabled={!!edicion.id}
                onChange={(e) => set('nombre_conexion', e.target.value)} />
            </Campo>
            <Campo etiqueta="Ambiente">
              <select className={claseInput} value={d.ambiente} disabled={!!edicion.id}
                onChange={(e) => set('ambiente', e.target.value as DatosConexion['ambiente'])}>
                {AMBIENTES.map((a) => <option key={a}>{a}</option>)}
              </select>
            </Campo>
            {conKeyVault ? (
              <Campo etiqueta="Key Vault" error={errores.kv_url}>
                <input className={`${claseInput} font-mono`} value={d.kv_url ?? ''} placeholder="https://mi-kv.vault.azure.net/"
                  onChange={(e) => set('kv_url', e.target.value)} />
              </Campo>
            ) : (
              <Campo etiqueta="ID de la conexión de Fabric" error={errores.id_conexion_fabric}>
                <input className={`${claseInput} font-mono`} value={d.id_conexion_fabric}
                  onChange={(e) => set('id_conexion_fabric', e.target.value)} />
              </Campo>
            )}
            <Campo etiqueta="Tipo de origen">
              <select className={claseInput} value={d.tipo_origen}
                onChange={(e) => set('tipo_origen', e.target.value as DatosConexion['tipo_origen'])}>
                {TIPOS_ORIGEN.map((t) => <option key={t} value={t}>{NOMBRE_TIPO_ORIGEN[t]}</option>)}
              </select>
            </Campo>
            {conKeyVault && (
              <>
                <div className="sm:col-span-2 text-xs text-gray-500">
                  Se lee con una notebook del integrador (Microsoft Graph). Indicá los <b>nombres</b> de los secretos del
                  service principal en Key Vault, no sus valores.
                </div>
                <Campo etiqueta="Secreto: client id" error={errores.secreto_client_id}>
                  <input className={`${claseInput} font-mono`} value={d.secreto_client_id ?? ''} placeholder="sp-client-id"
                    onChange={(e) => set('secreto_client_id', e.target.value)} />
                </Campo>
                <Campo etiqueta="Secreto: client secret" error={errores.secreto_client_secret}>
                  <input className={`${claseInput} font-mono`} value={d.secreto_client_secret ?? ''} placeholder="sp-client-secret"
                    onChange={(e) => set('secreto_client_secret', e.target.value)} />
                </Campo>
                <Campo etiqueta="Secreto: tenant" error={errores.secreto_tenant}>
                  <input className={`${claseInput} font-mono`} value={d.secreto_tenant ?? ''} placeholder="sp-tenant"
                    onChange={(e) => set('secreto_tenant', e.target.value)} />
                </Campo>
              </>
            )}
            <div className="sm:col-span-2">
              <Campo etiqueta="Descripción">
                <input className={claseInput} value={d.descripcion ?? ''} onChange={(e) => set('descripcion', e.target.value)} />
              </Campo>
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={d.activo} onChange={(e) => set('activo', e.target.checked)} />
              Activa
            </label>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Boton onClick={() => setEdicion(null)}>Cancelar</Boton>
            <Boton variante="primario" disabled={guardando || Object.keys(errores).length > 0} onClick={() => void guardar()}>
              {guardando ? 'Guardando…' : 'Guardar'}
            </Boton>
          </div>
        </Card>
      )}

      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-gray-200 text-sm">
          <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-4 py-3">Nombre</th>
              <th className="px-4 py-3">Ambiente</th>
              <th className="px-4 py-3">Tipo</th>
              <th className="px-4 py-3">ID de Fabric</th>
              <th className="px-4 py-3">Estado</th>
              <th className="px-4 py-3">Última modificación</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {conexiones.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-gray-400">No hay conexiones.</td></tr>
            )}
            {conexiones.map((c) => (
              <tr key={c.id}>
                <td className="px-4 py-3 font-medium">
                  {c.nombre_conexion}
                  {c.descripcion && <div className="text-xs font-normal text-gray-500">{c.descripcion}</div>}
                </td>
                <td className="px-4 py-3">{c.ambiente}</td>
                <td className="px-4 py-3">{NOMBRE_TIPO_ORIGEN[c.tipo_origen] ?? c.tipo_origen}</td>
                <td className="px-4 py-3 font-mono text-xs">
                  {c.id_conexion_fabric ?? (c.kv_url ? `Key Vault: ${c.secreto_client_secret}` : '—')}
                </td>
                <td className="px-4 py-3">{c.activo ? <Badge tono="verde">Activa</Badge> : <Badge tono="gris">Inactiva</Badge>}</td>
                <td className="px-4 py-3 text-xs text-gray-500">{c.modificado_por}<br />{fmtFecha(c.modificado_en)}</td>
                <td className="px-4 py-3 text-right">
                  <Boton onClick={() => setEdicion({ id: c.id, datos: {
                    nombre_conexion: c.nombre_conexion, ambiente: c.ambiente, id_conexion_fabric: c.id_conexion_fabric ?? '',
                    tipo_origen: c.tipo_origen, kv_url: c.kv_url ?? '', secreto_client_id: c.secreto_client_id ?? '',
                    secreto_client_secret: c.secreto_client_secret ?? '', secreto_tenant: c.secreto_tenant ?? '',
                    descripcion: c.descripcion ?? '', activo: c.activo } })}>
                    Editar
                  </Boton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
