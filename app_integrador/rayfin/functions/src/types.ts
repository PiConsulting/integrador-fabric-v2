/**
 * Function schema types for RayfinClient.
 *
 * AUTO-GENERATED — do not edit manually.
 * Re-generated automatically when function source files change.
 *
 * If this file is not updating automatically, run:
 *   rayfin dev functions apply
 *
 * The schema is a closed object type: only the function names listed
 * below are accepted by RayfinClient.functions.<name>.invoke(...).
 * Adding, renaming, or changing the signature of a udf.func() call
 * regenerates this file and surfaces type errors at every consumer.
 *
 * IMPORTANT: This file must NOT import any Node.js packages — it is
 * resolved by the frontend app's TypeScript compiler.
 */

export type AppFunctionsSchema = {
  lanzarCarga: {
    input: { tablaId: string; ambiente: string };
    output: { jobInstanceId: string; ambiente: string };
  };
  estadoCarga: {
    input: { jobInstanceId: string; ambiente: string };
    output: { estado: string; fin?: undefined | string; error?: undefined | string };
  };
  darDeBajaTabla: {
    input: { tablaId: string; borrarDatos: boolean };
    output: { filasBorradas: string[]; tablasBorradas: string[]; tablasInexistentes: string[] };
  };
  ejecutarIdentidad: {
    input: { ambiente: string; modo: string };
    output: { jobInstanceId: string };
  };
  estadoIdentidad: {
    input: { ambiente: string };
    output: { estado: string; resultado: string };
  };
  sincronizarProgramacion: {
    input: Record<string, never>;
    output: { horas: string[]; jobInstanceId: string };
  };
  obtenerProgramacion: {
    input: Record<string, never>;
    output: { horas: string[]; activa: boolean };
  };
  listarPerfiles: {
    input: Record<string, never>;
    output: { perfil: string; environment: string; pool: null | string; tamanoNodo: null | string; vCoresNodo: null | number; memoriaNodo: null | string; coresExecutor: null | number; memoriaExecutor: null | string; maxExecutors: null | number; publicado: boolean }[];
  };
};
