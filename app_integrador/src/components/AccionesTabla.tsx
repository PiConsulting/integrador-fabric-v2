import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Confirmacion } from '@/components/Confirmacion';
import { Boton } from '@/components/ui';
import { useAuth } from '@/hooks/AuthContext';
import { useAmbientes } from '@/hooks/useAmbientes';
import { useCargas } from '@/hooks/cargas';
import { useEsAdmin } from '@/hooks/useEsAdmin';
import { useToast } from '@/hooks/toast';
import { mensajeError } from '@/lib/formato';
import { origenLegible, rutasDeBaja } from '@/lib/reglas';
import {
  cambiarActivoDev,
  cambiarHabilitacionProd,
  darDeBajaTabla,
  lanzarCarga,
  sincronizarProgramacion,
  type Habilitacion,
  type Tabla,
} from '@/services/integrador';

/**
 * Acciones sobre una tabla: Editar, Cargar DEV, Pausar/Reactivar, Habilitar/Quitar PROD y, con `conBaja`, Dar de baja.
 * Sin ambiente DEV, en lugar de Cargar DEV y Pausar, los administradores tienen Cargar PROD.
 * `compacto`: botones chicos en una sola línea, para la fila de la lista.
 */
export function AccionesTabla({
  tabla: t,
  hab,
  enCurso,
  compacto = false,
  conBaja = false,
  onCambio,
}: {
  tabla: Tabla;
  hab?: Habilitacion;
  /** Hay una carga en curso: no se puede lanzar otra. */
  enCurso: boolean;
  compacto?: boolean;
  conBaja?: boolean;
  onCambio: () => unknown;
}) {
  const { user } = useAuth();
  const esAdmin = useEsAdmin();
  const { conDev } = useAmbientes();
  const toast = useToast();
  const navigate = useNavigate();
  const { registrar, olvidar } = useCargas();
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<'prod' | 'baja' | null>(null);
  const [borrarDatos, setBorrarDatos] = useState(false);

  const puedeEditar = esAdmin || t.owner_id === user?.id;
  // Nombre de la tabla en el integrador (destino origen.tabla), no el objeto que lee en el origen.
  const nombre = t.origen ? `${t.origen}.${t.nombre}` : origenLegible(t);
  const enProd = !!hab?.activo;

  async function accion(clave: string, fn: () => Promise<void>) {
    setOcupado(clave);
    try {
      await fn();
      await onCambio();
    } catch (err) {
      toast('rojo', mensajeError(err));
    } finally {
      setOcupado(null);
    }
  }

  const cargarAhora = (ambiente: 'DEV' | 'PROD') =>
    accion('cargar', async () => {
      const job = await lanzarCarga(t.id, ambiente);
      if (job) {
        registrar({ tablaId: t.id, job, ambiente, etiqueta: nombre });
        toast('verde', `Carga lanzada en ${ambiente} para ${nombre}. Te avisamos cuando termine.`);
      } else {
        toast('verde', `Carga lanzada en ${ambiente} para ${nombre}. El resultado aparece en el historial.`);
      }
    });

  const cambiarDev = () =>
    accion('act', async () => {
      await cambiarActivoDev(t.id, !t.activo_dev);
      toast('verde', `${nombre}: carga en DEV ${t.activo_dev ? 'pausada' : 'reactivada'}.`);
    });

  const cambiarProd = async () => {
    const habilitar = !enProd;
    await accion('prod', async () => {
      await cambiarHabilitacionProd(t.id, habilitar, hab);
      const hecho = `${nombre} ${habilitar ? 'quedó habilitada en' : 'ya no se carga en'} PROD.`;
      try {
        const horas = await sincronizarProgramacion();
        toast('verde', `${hecho} Programación de PROD: ${horas.length ? horas.join(', ') : 'sin horarios'}.`);
      } catch (err) {
        toast('amarillo', `${hecho} Pero no se pudo actualizar la programación de PROD: ${mensajeError(err)}`);
      }
    });
    setConfirmar(null);
  };

  const darDeBaja = async () => {
    setOcupado('baja');
    try {
      const r = await darDeBajaTabla(t.id, borrarDatos);
      olvidar(t.id);
      const borradas = r.tablasBorradas.length ? ` Se borraron: ${r.tablasBorradas.join(', ')}.` : '';
      toast('verde', `Se dio de baja ${nombre}.${borradas}`);
      navigate('/tablas');
    } catch (err) {
      toast('rojo', mensajeError(err));
      setOcupado(null);
      setConfirmar(null);
    }
  };

  const rutas = rutasDeBaja(t);

  return (
    <div
      className={
        compacto
          ? 'flex flex-nowrap justify-end gap-1.5 [&_button]:px-2.5 [&_button]:py-1 [&_button]:text-xs'
          : 'flex flex-nowrap items-center justify-end gap-2'
      }
    >
      {puedeEditar && (
        <Link to={`/tablas/${t.id}/editar`}>
          <Boton>Editar</Boton>
        </Link>
      )}
      {conDev && puedeEditar && t.activo_dev && (
        <Boton
          disabled={ocupado !== null || enCurso}
          title={enCurso ? 'Ya hay una carga en curso para esta tabla.' : 'Lanzar una carga en DEV ahora'}
          onClick={() => void cargarAhora('DEV')}
        >
          {ocupado === 'cargar' ? 'Lanzando…' : 'Cargar DEV'}
        </Boton>
      )}
      {!conDev && esAdmin && enProd && (
        <Boton
          disabled={ocupado !== null || enCurso}
          title={enCurso ? 'Ya hay una carga en curso para esta tabla.' : 'Lanzar una carga en PROD ahora'}
          onClick={() => void cargarAhora('PROD')}
        >
          {ocupado === 'cargar' ? 'Lanzando…' : 'Cargar PROD'}
        </Boton>
      )}
      {conDev && puedeEditar && (
        <Boton
          disabled={ocupado !== null}
          title={t.activo_dev ? 'Pausar la carga en DEV' : 'Reactivar la carga en DEV'}
          onClick={() => void cambiarDev()}
        >
          {t.activo_dev ? 'Pausar' : 'Reactivar'}
        </Boton>
      )}
      {esAdmin && (
        <Boton variante={enProd ? 'peligro' : 'primario'} disabled={ocupado !== null} onClick={() => setConfirmar('prod')}>
          {enProd ? 'Quitar PROD' : 'Habilitar PROD'}
        </Boton>
      )}
      {esAdmin && conBaja && (
        <Boton
          variante="peligro"
          disabled={ocupado !== null || enProd}
          title={enProd ? 'Quitala de PROD antes de darla de baja.' : 'Eliminar la tabla del integrador'}
          onClick={() => {
            setBorrarDatos(false);
            setConfirmar('baja');
          }}
        >
          Dar de baja
        </Boton>
      )}

      {confirmar === 'prod' && (
        <Confirmacion
          titulo={enProd ? `¿Quitar ${nombre} de PROD?` : `¿Habilitar ${nombre} en PROD?`}
          textoConfirmar={enProd ? 'Quitar PROD' : 'Habilitar PROD'}
          variante={enProd ? 'peligro' : 'primario'}
          ocupado={ocupado === 'prod'}
          onConfirmar={() => void cambiarProd()}
          onCancelar={() => setConfirmar(null)}
        >
          {enProd ? (
            <p>Deja de cargarse en producción y sus horarios de PROD dejan de programarse.</p>
          ) : (
            <p>
              Verificá que la conexión <b>{t.conector}</b> exista en PROD. La tabla se carga en producción en los
              horarios de PROD que tenga asignados.
            </p>
          )}
        </Confirmacion>
      )}

      {confirmar === 'baja' && (
        <Confirmacion
          titulo={`¿Dar de baja ${nombre}?`}
          textoConfirmar="Dar de baja"
          variante="peligro"
          ocupado={ocupado === 'baja'}
          onConfirmar={() => void darDeBaja()}
          onCancelar={() => setConfirmar(null)}
        >
          <p>
            Se borra la tabla del integrador: su configuración, el origen y los horarios. Deja de cargarse y no se puede
            deshacer. El historial de corridas del log se conserva.
          </p>
          <label className="flex items-start gap-2 font-medium text-gray-800">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={borrarDatos}
              disabled={ocupado === 'baja'}
              onChange={(e) => setBorrarDatos(e.target.checked)}
            />
            Borrar también las tablas de Bronze, Silver y staging
          </label>
          {rutas && (
            <ul className={`ml-6 space-y-0.5 font-mono text-xs ${borrarDatos ? 'text-red-700' : 'text-gray-500'}`}>
              <li>{rutas.bronze}</li>
              <li>{rutas.staging}</li>
              <li>{rutas.silver}</li>
            </ul>
          )}
          <p className={`text-xs ${borrarDatos ? 'font-semibold text-red-700' : 'text-gray-500'}`}>
            {borrarDatos
              ? 'Los datos borrados no se pueden recuperar.'
              : 'Si no las borrás, quedan en los lakehouses pero dejan de actualizarse.'}
          </p>
        </Confirmacion>
      )}
    </div>
  );
}
