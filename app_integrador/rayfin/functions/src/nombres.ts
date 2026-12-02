/**
 * Réplica de `camelToSnake` de la app (src/lib/reglas.ts), que a su vez replica la nomenclatura de `nb_int_utils`.
 * Si cambia allá, hay que cambiarla acá.
 */
export function camelToSnake(nombre: string): string {
  let s = nombre.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  s = s.trim().replace(/ /g, '_');
  s = s.replace(/([A-Z]\d+)x([A-Z])/g, '$1_x_$2');
  s = s.replace(/(.)([A-Z][a-z]+)/g, '$1_$2');
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
  s = s.replace(/[^0-9a-zA-Z_]+/g, '_');
  s = s.replace(/_+/g, '_');
  s = s.replace(/^_+|_+$/g, '').toLowerCase();
  if (!s) {
    throw new Error(`El nombre '${nombre}' queda vacío al convertirlo a snake_case.`);
  }
  return s;
}
