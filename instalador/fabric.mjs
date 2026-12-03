/**
 * Cliente minimo de la API de Fabric para el instalador (Node 20+, sin dependencias salvo @azure/identity).
 */
import { readFileSync } from 'node:fs';

export const API = 'https://api.fabric.microsoft.com/v1';
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export class Fabric {
  /** @param {() => Promise<string>} token funcion que devuelve un token vigente de la API de Fabric */
  constructor(token) {
    this.token = token;
  }

  async #auth() {
    return { Authorization: `Bearer ${await this.token()}` };
  }

  async call(metodo, ruta, cuerpo, ok = [200, 201, 202]) {
    const url = ruta.startsWith('http') ? ruta : API + ruta;
    let r;
    for (let intento = 0; intento < 6; intento++) {
      r = await fetch(url, {
        method: metodo,
        headers: { ...(await this.#auth()), 'Content-Type': 'application/json' },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      });
      if (r.status !== 429) break;
      await esperar(Number(r.headers.get('Retry-After') ?? 20) * 1000);
    }
    if (r.status === 202 && r.headers.get('Location') && metodo !== 'GET') {
      return this.#esperarOperacion(r);
    }
    const texto = await r.text();
    if (!ok.includes(r.status)) {
      throw new Error(`${metodo} ${ruta} -> ${r.status} ${texto.slice(0, 400)}`);
    }
    return texto ? JSON.parse(texto) : {};
  }

  async #esperarOperacion(r) {
    const loc = r.headers.get('Location');
    const pausa = Number(r.headers.get('Retry-After') ?? 3) * 1000;
    for (let i = 0; i < 180; i++) {
      await esperar(pausa);
      const j = await (await fetch(loc, { headers: await this.#auth() })).json().catch(() => ({}));
      if (j.status === 'Succeeded') {
        const res = await fetch(`${loc.replace(/\/$/, '')}/result`, { headers: await this.#auth() });
        return res.ok ? res.json().catch(() => ({})) : {};
      }
      if (j.status === 'Failed' || j.status === 'Undefined') {
        throw new Error(`Operacion fallida: ${JSON.stringify(j).slice(0, 400)}`);
      }
    }
    throw new Error('La operacion no termino a tiempo');
  }

  async lista(ruta) {
    const out = [];
    let url = ruta;
    while (url) {
      const j = await this.call('GET', url);
      out.push(...(j.value ?? []));
      url = j.continuationUri;
    }
    return out;
  }

  /** Id de la carpeta `ruta` (a/b/c) del workspace, creando las que falten. Ruta vacia: null (raiz). */
  async carpeta(ws, ruta) {
    const carpetas = await this.lista(`/workspaces/${ws}/folders`);
    let padre = null;
    for (const parte of ruta.split('/').filter(Boolean)) {
      let c = carpetas.find((x) => x.displayName === parte && (x.parentFolderId ?? null) === padre);
      if (!c) {
        c = await this.call('POST', `/workspaces/${ws}/folders`, { displayName: parte, ...(padre ? { parentFolderId: padre } : {}) });
        carpetas.push(c);
      }
      padre = c.id;
    }
    return padre;
  }

  /** Crea el item o actualiza su definicion si ya existe (lo busca por nombre y tipo). Devuelve su id. */
  async crearOActualizar(ws, nombre, tipo, carpetaId, definicion) {
    const existente = (await this.lista(`/workspaces/${ws}/items?type=${tipo}`)).find((i) => i.displayName === nombre);
    if (existente) {
      await this.call('POST', `/workspaces/${ws}/items/${existente.id}/updateDefinition`, { definition: definicion });
      return existente.id;
    }
    await this.call('POST', `/workspaces/${ws}/items`, {
      displayName: nombre, type: tipo, definition: definicion, ...(carpetaId ? { folderId: carpetaId } : {}),
    });
    const nuevo = (await this.lista(`/workspaces/${ws}/items?type=${tipo}`)).find((i) => i.displayName === nombre);
    if (!nuevo) throw new Error(`No se encontro ${nombre} despues de crearlo`);
    return nuevo.id;
  }

  /** Lanza un job y espera a que termine. Devuelve la instancia del job. */
  async correrJob(ws, itemId, tipo, parametros, limiteMin = 120) {
    const r = await fetch(`${API}/workspaces/${ws}/items/${itemId}/jobs/instances?jobType=${tipo}`, {
      method: 'POST',
      headers: { ...(await this.#auth()), 'Content-Type': 'application/json' },
      body: JSON.stringify(parametros ? { executionData: { parameters: parametros } } : {}),
    });
    if (r.status !== 202) throw new Error(`No se pudo lanzar el job: ${r.status} ${(await r.text()).slice(0, 300)}`);
    const loc = r.headers.get('Location');
    for (let i = 0; i < limiteMin * 4; i++) {
      await esperar(15000);
      const j = await (await fetch(loc, { headers: await this.#auth() })).json();
      if (['Completed', 'Failed', 'Cancelled', 'Deduped'].includes(j.status)) return j;
    }
    throw new Error('El job no termino a tiempo');
  }
}

const b64 = (texto) => Buffer.from(texto, 'utf8').toString('base64');

/** Definicion ipynb de una notebook a partir del .py con celdas `# CELL` (mismo formato que despliegue/notebooks.py). */
export function definicionNotebook(rutaPy) {
  const celdas = [];
  let actual = null;
  for (const linea of readFileSync(rutaPy, 'utf8').split(/(?<=\n)/)) {
    if (linea.startsWith('# CELL')) {
      if (actual) celdas.push(actual);
      actual = { parametros: linea.includes('PARAMETERS'), lineas: [] };
    } else if (actual) {
      actual.lineas.push(linea);
    }
  }
  if (actual) celdas.push(actual);
  const nb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      language_info: { name: 'python' },
      kernel_info: { name: 'synapse_pyspark' },
      kernelspec: { name: 'synapse_pyspark', display_name: 'Synapse PySpark' },
      dependencies: {},
    },
    cells: celdas.map((c) => ({
      cell_type: 'code',
      source: c.lineas.join('').replace(/^\n+|\n+$/g, '').split(/(?<=\n)/),
      execution_count: null,
      outputs: [],
      metadata: c.parametros ? { tags: ['parameters'] } : {},
    })),
  };
  return { format: 'ipynb', parts: [{ path: 'notebook-content.ipynb', payload: b64(JSON.stringify(nb)), payloadType: 'InlineBase64' }] };
}

export function definicionPipeline(contenido) {
  return { parts: [{ path: 'pipeline-content.json', payload: b64(JSON.stringify(contenido, null, 2)), payloadType: 'InlineBase64' }] };
}

/** Notebook de Python puro (sin Spark): arranca en segundos y no ocupa una sesion de Spark de la capacidad. */
export function definicionNotebookPython(codigo) {
  const nb = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      language_info: { name: 'python' },
      kernel_info: { name: 'jupyter', jupyter_kernel_name: 'python3.11' },
      kernelspec: { name: 'jupyter', display_name: 'Jupyter' },
      microsoft: { language: 'python', language_group: 'jupyter_python' },
      dependencies: {},
    },
    cells: [{ cell_type: 'code', source: codigo.split(/(?<=\n)/), execution_count: null, outputs: [], metadata: {} }],
  };
  return { format: 'ipynb', parts: [{ path: 'notebook-content.ipynb', payload: b64(JSON.stringify(nb)), payloadType: 'InlineBase64' }] };
}
