import { MARCA } from '@/marca.generated';

/** Logo de la instalación o, si no hay, su nombre en texto. */
export function LogoMarca({ className = '' }: { className?: string }) {
  if (MARCA.logo) {
    return <img src={MARCA.logo} alt={MARCA.nombre} className={`w-auto ${className}`} />;
  }
  return <span className={`flex items-center whitespace-nowrap text-lg font-bold text-brand-600 ${className}`}>{MARCA.nombre}</span>;
}
