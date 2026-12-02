import { useState, type ReactNode } from 'react';

const LIMITE = 300;

/** Texto largo (por ejemplo, un mensaje de error) recortado a ~3 líneas, con "ver más" / "ver menos". */
export function TextoExpandible({
  texto,
  prefijo,
  className = '',
}: {
  texto: string;
  prefijo?: ReactNode;
  className?: string;
}) {
  const [abierto, setAbierto] = useState(false);
  const largo = texto.length > LIMITE || texto.split('\n').length > 3;
  const visible = !largo || abierto ? texto : `${texto.slice(0, LIMITE).trimEnd()}…`;
  return (
    <div className={className}>
      <p className={`whitespace-pre-wrap break-words ${largo && !abierto ? 'line-clamp-3' : ''}`}>
        {prefijo}
        {visible}
      </p>
      {largo && (
        <button
          type="button"
          className="mt-0.5 text-xs font-semibold text-gray-500 hover:text-gray-700 hover:underline"
          onClick={() => setAbierto((a) => !a)}
        >
          {abierto ? 'ver menos' : 'ver más'}
        </button>
      )}
    </div>
  );
}
