import { rayfinLocalDev } from '@microsoft/rayfin-local-dev/vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react-swc';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/** Marca de la instalación (scripts/configurar-instalacion.mjs). Sin archivo generado, la app queda neutra. */
interface Marca {
  nombre: string;
  colorPrimario: string;
  colorAcento: string;
  colorTexto: string;
  fuente: string | null;
  icono: string | null;
}

function leerMarca(): Marca {
  const ruta = resolve(import.meta.dirname, 'src/marca.generated.json');
  const neutra: Marca = {
    nombre: 'Integrador',
    colorPrimario: '#1f4e79',
    colorAcento: '#2e86de',
    colorTexto: '#1f2937',
    fuente: null,
    icono: null,
  };
  return existsSync(ruta) ? { ...neutra, ...(JSON.parse(readFileSync(ruta, 'utf8')) as Partial<Marca>) } : neutra;
}

const escapar = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Aplica la marca al HTML: título, color del navegador, ícono, fuente y variables de color que usa main.css. */
function marcaHtml(): Plugin {
  return {
    name: 'marca-instalacion',
    transformIndexHtml(html) {
      const m = leerMarca();
      const fuente = m.fuente
        ? `<link rel="preconnect" href="https://fonts.googleapis.com" />\n` +
          `    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />\n` +
          `    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(m.fuente)}:wght@400;500;600;700&display=swap" />`
        : '';
      const variables =
        `:root{--marca-primario:${m.colorPrimario};--marca-acento:${m.colorAcento};--marca-texto:${m.colorTexto};` +
        `--marca-fuente:${m.fuente ? `'${m.fuente}', ` : ''}ui-sans-serif, system-ui, 'Segoe UI', sans-serif;}`;
      return html
        .replace('%MARCA_NOMBRE%', escapar(m.nombre))
        .replace('%MARCA_COLOR%', m.colorPrimario)
        .replace('%MARCA_ICONO%', m.icono ?? '/favicon.svg')
        .replace('<!-- %MARCA_HEAD% -->', `${fuente}\n    <style>${variables}</style>`);
    },
  };
}

export default defineConfig(({ mode, command }) => {
  // Pin the dev server to Rayfin's per-project port (VITE_PORT, mapped from
  // RAYFIN_PUBLIC_FRONTEND_PORT in .env.local) so multiple local frontends
  // don't collide and the deployed backend can allow-list one stable origin.
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const port = env.VITE_PORT ? Number(env.VITE_PORT) : undefined;

  // Fail the production build early when the Rayfin publishable key is missing
  // for a remote backend. Vite statically inlines `import.meta.env.*`, so an
  // unset key would otherwise ship as `undefined` and only crash at runtime.
  // A localhost API URL resolves to the local-dev path, which needs no key.
  if (command === 'build') {
    const apiUrl = env.VITE_RAYFIN_API_URL;
    const isRemoteBackend =
      !!apiUrl && !/^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/.test(apiUrl);
    if (isRemoteBackend && !env.VITE_RAYFIN_PUBLISHABLE_KEY) {
      throw new Error(
        'Missing required Rayfin client environment variable: VITE_RAYFIN_PUBLISHABLE_KEY.\n' +
          'Regenerate .env.local from rayfin/.env with: rayfin env --framework vite\n' +
          '(run `rayfin up` first if rayfin/.env has not been populated yet).'
      );
    }
  }

  return {
    plugins: [
      react({
        // Rayfin entities use TC39 Stage-3 decorators, which SWC rejects by
        // default ("Expression expected" at `@entity()`). Enable them so the
        // frontend can import entity classes at runtime, e.g. for
        // getFieldConstraints() or toStandardSchema().
        useAtYourOwnRisk_mutateSwcOptions({ jsc }) {
          if (!jsc?.parser) return;
          jsc.parser.decorators = true;
          jsc.transform = { ...jsc.transform, decoratorVersion: '2022-03' };
        },
      }),
      tailwindcss(),
      rayfinLocalDev(),
      marcaHtml(),
    ],
    resolve: {
      alias: {
        '@': resolve(import.meta.dirname, 'src'),
      },
    },
    ...(port ? { server: { port, strictPort: true } } : {}),
    build: {
      target: 'es2022',
    },
    esbuild: {
      target: 'es2022',
    },
    optimizeDeps: {
      esbuildOptions: {
        target: 'es2022',
      },
    },
  };
});
