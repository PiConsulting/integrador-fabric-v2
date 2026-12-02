import { Ambiente } from './Ambiente.js';
import { Conexion } from './Conexion.js';
import { HabilitacionProd } from './HabilitacionProd.js';
import { Horario } from './Horario.js';
import { OrigenArchivo } from './OrigenArchivo.js';
import { OrigenBaseDatos } from './OrigenBaseDatos.js';
import { SistemaOrigen } from './SistemaOrigen.js';
import { TablaIngesta } from './TablaIngesta.js';

export type AppSchema = {
  Conexion: Conexion;
  SistemaOrigen: SistemaOrigen;
  TablaIngesta: TablaIngesta;
  OrigenBaseDatos: OrigenBaseDatos;
  OrigenArchivo: OrigenArchivo;
  HabilitacionProd: HabilitacionProd;
  Horario: Horario;
  Ambiente: Ambiente;
};

export const schema = [Conexion, SistemaOrigen, TablaIngesta, OrigenBaseDatos, OrigenArchivo, HabilitacionProd, Horario, Ambiente];
