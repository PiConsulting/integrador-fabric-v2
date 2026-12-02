import { useCallback, useEffect, useState } from 'react';

import { Aviso, Badge, Boton, Campo, Card, Cargando, claseInput } from '@/components/ui';
import { fmtFecha, mensajeError } from '@/lib/formato';
import { guardarOrigen, listarOrigenes, type DatosOrigen, type SistemaOrigen } from '@/services/integrador';

const VACIO: DatosOrigen = { abreviatura: '', nombre: '', descripcion: '', activo: true };
const ABREVIATURA = /^[a-z][a-z0-9_]*$/;

export function OrigenesPage() {
  const [origenes, setOrigenes] = useState<SistemaOrigen[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [edicion, setEdicion] = useState<{ id?: string; datos: DatosOrigen } | null>(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setOrigenes(await listarOrigenes());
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
  const errores: Record<string, string> = {};
  if (d) {
    if (!ABREVIATURA.test(d.abreviatura.trim())) {
      errores.abreviatura = 'En snake_case: minúsculas, números y guion bajo, empezando con una letra.';
    }
    if (!d.nombre.trim()) errores.nombre = 'El nombre del sistema es obligatorio.';
  }

  async function guardar() {
    if (!edicion || Object.keys(errores).length) return;
    setGuardando(true);
    setError(null);
    try {
      await guardarOrigen(edicion.datos, edicion.id);
      setEdicion(null);
      await cargar();
    } catch (err) {
      const m = mensajeError(err);
      setError(/unique|duplicate|UNIQUE/i.test(m) ? 'Ya existe un origen con esa abreviatura.' : m);
    } finally {
      setGuardando(false);
    }
  }

  const set = <K extends keyof DatosOrigen>(k: K, v: DatosOrigen[K]) =>
    setEdicion((e) => (e ? { ...e, datos: { ...e.datos, [k]: v } } : e));

  if (cargando) return <Cargando />;

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-xl font-semibold text-ink">Orígenes</h1>
          <p className="text-sm text-gray-500">
            Registro de abreviaturas de los sistemas fuente. La abreviatura es el esquema de las tablas en Bronze y Silver
            (lh_bronze.&lt;origen&gt;, lh_silver.&lt;origen&gt;).
          </p>
        </div>
        <Boton variante="primario" onClick={() => setEdicion({ datos: VACIO })}>Nuevo origen</Boton>
      </div>

      {error && <Aviso>{error}</Aviso>}

      {edicion && d && (
        <Card titulo={edicion.id ? 'Editar origen' : 'Nuevo origen'}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Campo
              etiqueta="Abreviatura"
              ayuda={edicion.id ? 'No se puede cambiar: es el esquema de las tablas ya creadas.' : 'Por ejemplo dom o api_tickets.'}
              error={errores.abreviatura}
            >
              <input className={`${claseInput} font-mono`} value={d.abreviatura} disabled={!!edicion.id}
                onChange={(e) => set('abreviatura', e.target.value)} />
            </Campo>
            <Campo etiqueta="Sistema" ayuda="Por ejemplo ERP o CRM." error={errores.nombre}>
              <input className={claseInput} value={d.nombre} onChange={(e) => set('nombre', e.target.value)} />
            </Campo>
            <div className="sm:col-span-2">
              <Campo etiqueta="Descripción">
                <input className={claseInput} value={d.descripcion ?? ''} onChange={(e) => set('descripcion', e.target.value)} />
              </Campo>
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={d.activo} onChange={(e) => set('activo', e.target.checked)} />
              Activo (se puede elegir en tablas nuevas)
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
              <th className="px-4 py-3">Abreviatura</th>
              <th className="px-4 py-3">Sistema</th>
              <th className="px-4 py-3">Estado</th>
              <th className="px-4 py-3">Última modificación</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {origenes.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-8 text-center text-gray-400">No hay orígenes.</td></tr>
            )}
            {origenes.map((o) => (
              <tr key={o.id}>
                <td className="px-4 py-3 font-mono font-medium">{o.abreviatura}</td>
                <td className="px-4 py-3">
                  {o.nombre}
                  {o.descripcion && <div className="text-xs text-gray-500">{o.descripcion}</div>}
                </td>
                <td className="px-4 py-3">{o.activo ? <Badge tono="verde">Activo</Badge> : <Badge tono="gris">Inactivo</Badge>}</td>
                <td className="px-4 py-3 text-xs text-gray-500">{o.modificado_por}<br />{fmtFecha(o.modificado_en)}</td>
                <td className="px-4 py-3 text-right">
                  <Boton onClick={() => setEdicion({ id: o.id, datos: {
                    abreviatura: o.abreviatura, nombre: o.nombre, descripcion: o.descripcion ?? '', activo: o.activo } })}>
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
