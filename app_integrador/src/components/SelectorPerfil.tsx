import { useEffect, useState } from 'react';

import { Boton } from '@/components/ui';
import { useToast } from '@/hooks/toast';
import { mensajeError } from '@/lib/formato';
import type { DatosTabla } from '@/lib/reglas';
import { cambiarPerfil, describirPerfil, listarPerfiles, type PerfilDisponible } from '@/services/integrador';

type Perfil = DatosTabla['perfil_computo'];

const claseSelect =
  'rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-ink shadow-sm focus:border-brand-500 ' +
  'focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-gray-50 disabled:text-gray-500';

/**
 * Desplegable para asignar el perfil de cómputo de una tabla. Muestra el pool real de cada perfil
 * y viene preseleccionado con el sugerido. Se aplica en la próxima carga.
 * Compacto (por defecto): una sola línea, el detalle del pool queda como tooltip.
 */
export function SelectorPerfil({
  tablaId,
  actual,
  sugerido,
  onAsignado,
  compacto = true,
}: {
  tablaId: string;
  actual: Perfil;
  sugerido?: string;
  onAsignado: () => unknown;
  compacto?: boolean;
}) {
  const [perfiles, setPerfiles] = useState<PerfilDisponible[] | null>(null);
  const [elegido, setElegido] = useState<string>(sugerido ?? actual);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => {
    listarPerfiles()
      .then(setPerfiles)
      .catch((err) => setError(`No se pudieron leer los perfiles: ${mensajeError(err)}`));
  }, []);

  useEffect(() => setElegido(sugerido ?? actual), [sugerido, actual]);

  async function asignar() {
    setOcupado(true);
    try {
      await cambiarPerfil(tablaId, elegido as Perfil);
      toast('verde', `Perfil ${elegido} asignado. Se aplica en la próxima carga.`);
      await onAsignado();
    } catch (err) {
      toast('rojo', `No se pudo asignar el perfil: ${mensajeError(err)}`);
    } finally {
      setOcupado(false);
    }
  }

  const detalle = perfiles?.find((p) => p.perfil === elegido);
  const ayuda = detalle ? `${describirPerfil(detalle)}. Se aplica en la próxima carga.` : undefined;

  return (
    <div className={compacto ? 'inline-flex flex-col items-end gap-1' : 'space-y-1'}>
      <div className="flex items-center gap-2">
        <select
          className={`${claseSelect} ${compacto ? 'w-52' : 'w-72'}`}
          value={elegido}
          title={ayuda}
          disabled={!perfiles || ocupado}
          onChange={(e) => setElegido(e.target.value)}
        >
          {!perfiles && <option value={elegido}>{elegido} (cargando…)</option>}
          {perfiles?.map((p) => (
            <option key={p.perfil} value={p.perfil} disabled={!p.publicado}>
              {p.perfil}
              {p.vCoresNodo ? ` · ${p.vCoresNodo} vCores` : ''}
              {p.perfil === actual ? ' (actual)' : ''}
              {p.perfil === sugerido && sugerido !== actual ? ' (sugerido)' : ''}
              {!p.publicado ? ' (sin publicar)' : ''}
            </option>
          ))}
        </select>
        <Boton
          variante="primario"
          title={ayuda}
          disabled={ocupado || elegido === actual}
          onClick={() => void asignar()}
        >
          {ocupado ? 'Asignando…' : 'Asignar'}
        </Boton>
      </div>
      {!compacto && ayuda && <p className="text-xs text-gray-500">{ayuda}</p>}
      {error && <p className="max-w-xs text-right text-xs text-red-700">{error}</p>}
    </div>
  );
}
