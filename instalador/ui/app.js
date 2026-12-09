// Instalador del integrador: pantalla unica con los pasos Cuenta -> Requisitos -> Configuracion -> Revision -> Instalacion -> Listo.
const TOKEN = new URLSearchParams(location.hash.slice(1)).get('t') ?? sessionStorage.getItem('token') ?? '';
sessionStorage.setItem('token', TOKEN);

const est = {
  pantalla: 'sesion',
  sesion: null,
  instalaciones: [],
  nombre: '',
  nueva: true,
  cfg: null,
  errores: {},
  archivos: {},
  workspaces: null,
  conexiones: null,
  opciones: {},
  eventos: [],
  plan: null,
  primeraVez: true,
  resumen: null,
  error: null,
  prueba: false,
};

// ---------------------------------------------------------------- Utilidades

async function api(metodo, ruta, cuerpo) {
  const r = await fetch(ruta, {
    method: metodo,
    headers: { 'X-Token': TOKEN, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
  return j;
}

/** Crea un elemento. attrs: class, on<evento>, y el resto como propiedad o atributo. Los hijos texto van como texto. */
function h(tag, attrs = {}, ...hijos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of hijos.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const leer = (obj, ruta) => ruta.split('.').reduce((o, k) => o?.[k], obj);
function escribir(obj, ruta, valor) {
  const partes = ruta.split('.');
  let o = obj;
  for (const p of partes.slice(0, -1)) o = o[p] ??= {};
  o[partes.at(-1)] = valor;
}
const duracion = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
};
const pantalla = () => document.getElementById('pantalla');

function irA(nombre) {
  est.pantalla = nombre;
  const orden = ['sesion', 'requisitos', 'formulario', 'plan', 'instalando', 'listo'];
  const i = orden.indexOf(nombre === 'error' ? (est.resumen ? 'listo' : est.plan ? 'instalando' : 'plan') : nombre === 'prueba' ? 'listo' : nombre);
  document.querySelectorAll('#pasos li').forEach((li, j) => {
    li.classList.toggle('hecho', j < i);
    li.classList.toggle('actual', j === i);
  });
  render();
  window.scrollTo({ top: 0 });
}

function render() {
  const p = pantalla();
  p.replaceChildren();
  document.querySelector('.barra')?.remove();
  ({ sesion: pantallaSesion, requisitos: pantallaRequisitos, formulario: pantallaFormulario, plan: pantallaPlan, instalando: pantallaInstalando,
    listo: pantallaListo, error: pantallaError, prueba: pantallaPrueba })[est.pantalla]();
  pintarUsuario();
}

function barra(mensaje, ...botones) {
  document.querySelector('.barra')?.remove();
  document.body.append(h('div', { class: 'barra' }, h('div', { class: 'barra-in' }, h('span', { class: 'mensaje' }, mensaje), ...botones)));
}

function pintarUsuario() {
  const u = document.getElementById('usuario');
  u.hidden = !est.sesion;
  if (!est.sesion) return;
  const puedeCambiar = ['sesion', 'requisitos', 'formulario'].includes(est.pantalla);
  u.replaceChildren(
    h('span', {}, 'Conectado como ', h('b', {}, est.sesion.usuario)),
    puedeCambiar ? h('button', { class: 'enlace-boton', onclick: () => iniciarSesion(true) }, 'Cambiar de cuenta') : '',
  );
}

// ---------------------------------------------------------------- 1. Cuenta

let errorSesion = null;
function pantallaSesion() {
  pantalla().append(
    h('div', { class: 'tarjeta centro' },
      errorSesion
        ? [
          h('h1', { class: 'titulo' }, 'No se pudo iniciar sesión'),
          h('div', { class: 'aviso error' }, errorSesion),
          h('div', { class: 'acciones', style: 'justify-content:center' },
            h('button', { class: 'boton', onclick: () => iniciarSesion(false) }, 'Reintentar'),
            h('button', { class: 'boton primario', onclick: () => iniciarSesion(true) }, 'Iniciar sesión en el navegador')),
        ]
        : [
          h('div', { class: 'girando' }),
          h('h1', { class: 'titulo', style: 'margin-top:18px' }, 'Conectando con tu cuenta de Microsoft'),
          h('p', { class: 'bajada' }, 'Si no hay una sesión de Azure CLI, se abre una pestaña para iniciar sesión. Usá una cuenta con rol Admin en el workspace donde vas a instalar.'),
        ]),
  );
}

async function iniciarSesion(otraCuenta) {
  errorSesion = null;
  const anterior = est.sesion?.usuario?.toLowerCase();
  est.sesion = null;
  irA('sesion');
  try {
    est.sesion = await api('POST', '/api/sesion', { otraCuenta });
    est.workspaces = null;
    est.conexiones = null;
    est.opciones = {};
    // El administrador propuesto es quien instala: si se cambia de cuenta, se cambia tambien (si no se edito).
    const nuevo = est.sesion.usuario?.toLowerCase() ?? '';
    if (est.cfg?.app && est.cfg.app.admins?.toLowerCase() === anterior) est.cfg.app.admins = nuevo.includes('@') ? nuevo : '';
    await (requisitosCompletos() ? abrirFormulario() : irA('requisitos'));
  } catch (e) {
    errorSesion = e.message;
    render();
  }
}

// ---------------------------------------------------------------- 1b. Requisitos

const RUNBOOK = 'https://github.com/PiConsulting/integrador-fabric-v2/blob/main/docs/instalacion.md';

/**
 * Lo que el cliente prepara antes de instalar, agrupado por quien tiene el permiso (el instalador no lo hace: requiere
 * permisos que no debe tener). La revision verifica casi todo, pero conviene tenerlo resuelto antes para no ir y volver.
 */
const GRUPOS_REQUISITOS = [
  { id: 'fabric', titulo: 'Capacidad y workspaces', quien: 'Admin de Fabric' },
  { id: 'sp', titulo: 'Service principal', quien: 'Admin de Azure (Entra ID y Key Vault) y de Fabric' },
  {
    id: 'conexiones', titulo: 'Conexiones de Fabric', quien: 'Admin de Fabric',
    nota: 'El instalador no crea conexiones: tienen que existir antes en Fabric. En la configuración las elegís de una lista, la revisión prueba que funcionen y quedan guardadas para el integrador.',
  },
];

const REQUISITOS = [
  {
    grupo: 'fabric', id: 'capacidad', titulo: 'Workspaces en una capacidad Fabric (F)',
    porque: 'El integrador corre en Spark y la app es una Fabric App: los dos necesitan capacidad. Con DEV y PROD, un workspace para cada uno.',
    como: 'Workspace settings → License info → asignar una capacidad F. F2 y F4 sirven para probar (no admiten pools propios y las cargas esperan su turno); para volumen, F32 o más.',
  },
  {
    grupo: 'fabric', id: 'admin', titulo: 'Tu usuario es Admin de los workspaces',
    porque: 'El instalador crea items y carpetas, asigna roles (a la identidad del workspace) y programa el mantenimiento.',
    como: 'Workspace → Manage access → tu usuario como Admin.',
  },
  {
    grupo: 'sp', id: 'sp', titulo: 'Un service principal para el integrador',
    porque: 'Los pipelines, sus programaciones y las conexiones usan esta identidad: las cargas no dependen de una persona (que se va, cambia la clave o pierde permisos).',
    como: 'Entra ID → App registrations → nueva aplicación con un client secret. Anotá cuándo vence el secreto.',
  },
  {
    grupo: 'sp', id: 'kv', titulo: 'Sus secretos en un Key Vault',
    porque: 'El instalador y la app guardan solo el Key Vault y los nombres de los secretos, nunca los valores. Tu usuario tiene que poder leerlos para instalar.',
    como: 'Key Vault → Secrets: client id y client secret (y el tenant, opcional). Tu usuario con rol Key Vault Secrets User (o política Get).',
  },
  {
    grupo: 'sp', id: 'tenant', titulo: 'Habilitado para usar la API de Fabric',
    porque: 'Opción del tenant: si el service principal no está habilitado, ninguna llamada suya a Fabric funciona.',
    como: 'Admin portal → Tenant settings → Developer settings → "Service principals can call Fabric public APIs": habilitada para toda la organización o para un grupo que incluya al service principal.',
  },
  {
    grupo: 'sp', id: 'sp_rol', titulo: 'Contributor de los workspaces',
    porque: 'Publica y ejecuta los pipelines; sin rol en el workspace no puede.',
    como: 'Workspace → Manage access → el service principal como Contributor (o más).',
  },
  {
    grupo: 'conexiones', id: 'con_pl', titulo: 'Conexión FabricDataPipelines',
    porque: 'El orquestador la usa para invocar los subpipelines (extracción y procesamiento de cada tabla).',
    como: 'Settings → Manage connections and gateways → New → tipo Fabric Data Pipelines, autenticada con el service principal (recomendado). La identidad del workspace también es válida, pero en algunos tenants no autentica (pasó en Pi).',
  },
  {
    grupo: 'conexiones', id: 'con_nb', titulo: 'Conexión Notebook',
    porque: 'Las notebooks del integrador corren con la identidad de esta conexión.',
    como: 'New → tipo Notebook, autenticada con el service principal (recomendado), con "Allow Code-First Artifacts" habilitado.',
  },
  {
    grupo: 'conexiones', id: 'con_user', titulo: 'El service principal tiene permiso User en las conexiones',
    porque: 'Los pipelines corren como el service principal: si no puede usar una conexión, Fabric la ve como inexistente.',
    como: 'En cada conexión (las dos anteriores y las de los orígenes) → Manage users → el service principal con permiso User.',
  },
  {
    grupo: 'conexiones', id: 'wi', titulo: 'Identidad del workspace (solo si alguna conexión la usa)', opcional: true,
    porque: 'Es la identidad con que se autentican las conexiones configuradas con "Workspace identity". El instalador le asigna rol Contributor.',
    como: 'Workspace settings → Workspace identity → + Workspace identity, en cada workspace.',
  },
];
const CLAVE_REQUISITOS = 'requisitos-integrador';
const tildados = () => new Set(JSON.parse(localStorage.getItem(CLAVE_REQUISITOS) ?? '[]'));
const requisitosCompletos = () => REQUISITOS.every((r) => r.opcional || tildados().has(r.id));

function pantallaRequisitos() {
  const marcados = tildados();
  const faltan = () => REQUISITOS.filter((r) => !r.opcional && !marcados.has(r.id)).length;
  const actualizarBarra = () => {
    const n = faltan();
    const m = document.querySelector('.barra .mensaje');
    if (m) m.textContent = n ? `Faltan ${n} ${n === 1 ? 'requisito obligatorio' : 'requisitos obligatorios'}.` : 'Todo listo: la revisión verifica igual cada punto antes de instalar.';
    const b = document.querySelector('.barra .boton.primario');
    if (b) b.disabled = n > 0;
  };
  pantalla().append(
    h('h1', { class: 'titulo' }, 'Antes de empezar'),
    h('p', { class: 'bajada' }, 'Esto lo prepara tu equipo antes de instalar, porque requiere permisos que el instalador no debe tener. El instalador no crea conexiones, service principals ni secretos: usa los que ya existen. ',
      'La revisión verifica casi todo, pero tenerlo listo evita ir y volver. ',
      h('a', { href: RUNBOOK, target: '_blank', rel: 'noopener' }, 'Guía completa')),
    ...GRUPOS_REQUISITOS.map((g) => h('div', { class: 'tarjeta requisitos' },
      h('div', { class: 'req-grupo' }, h('h2', {}, g.titulo), h('span', { class: 'ayuda' }, g.quien)),
      g.nota && h('div', { class: 'aviso amarillo req-nota' }, g.nota),
      REQUISITOS.filter((r) => r.grupo === g.id).map((r) => h('label', { class: 'requisito' },
        h('input', {
          type: 'checkbox', checked: marcados.has(r.id),
          onchange: (e) => {
            if (e.target.checked) marcados.add(r.id); else marcados.delete(r.id);
            localStorage.setItem(CLAVE_REQUISITOS, JSON.stringify([...marcados]));
            actualizarBarra();
          },
        }),
        h('div', {},
          h('div', { class: 'req-titulo' }, r.titulo, r.opcional && h('span', { class: 'etiqueta existente', style: 'margin-left:8px' }, 'opcional')),
          h('div', { class: 'req-texto' }, h('b', {}, 'Por qué: '), r.porque),
          h('div', { class: 'req-texto' }, h('b', {}, 'Cómo: '), r.como)))))),
  );
  barra('', h('button', { class: 'boton primario', onclick: () => abrirFormulario() }, 'Continuar'));
  actualizarBarra();
}

// ---------------------------------------------------------------- 2. Configuracion

async function abrirFormulario() {
  irA('formulario');
  try {
    const estado = await api('GET', '/api/estado');
    est.instalaciones = estado.instalaciones;
    est.carpeta = estado.carpetaInstalaciones;
    if (!est.cfg) await elegirInstalacion(est.instalaciones.length === 1 ? est.instalaciones[0] : '');
    [est.workspaces, est.conexiones] = await Promise.all([
      est.workspaces ?? api('GET', '/api/workspaces'),
      est.conexiones ?? api('GET', '/api/conexiones'),
    ]);
    for (const ws of [est.cfg.workspace_id, est.cfg.workspace_id_dev, est.cfg.app?.workspace_otro_ambiente, est.cfg.app_externa?.workspace_id]) {
      if (ws) await cargarOpciones(ws);
    }
  } catch (e) {
    est.errorCarga = e.message;
  }
  render();
}

async function elegirInstalacion(nombre) {
  const r = await api('GET', `/api/instalacion?nombre=${encodeURIComponent(nombre)}`);
  est.nombre = nombre;
  est.nueva = !nombre || r.nueva;
  est.cfg = r.cfg;
  est.errores = {};
  est.archivos = {};
}

async function cargarOpciones(ws) {
  if (!ws || est.opciones[ws]) return;
  est.opciones[ws] = { cargando: true };
  try {
    est.opciones[ws] = await api('GET', `/api/opciones-workspace?id=${ws}`);
  } catch (e) {
    est.opciones[ws] = { error: e.message, lakehouses: [], carpetas: [], apps: [] };
  }
}

function campo(etiqueta, ruta, { ayuda, placeholder, lista, tipo = 'text', ancho, alCambiar } = {}) {
  const error = est.errores[ruta];
  const idLista = lista ? `dl-${ruta.replace(/\./g, '-')}` : undefined;
  const ayudaEl = h('div', { class: 'ayuda' }, typeof ayuda === 'function' ? ayuda(leer(est.cfg, ruta) ?? '') : ayuda);
  return h('div', { class: `campo${error ? ' con-error' : ''}${ancho ? ' ancho' : ''}` },
    h('label', {}, etiqueta),
    h('input', {
      type: tipo, value: leer(est.cfg, ruta) ?? '', placeholder, list: idLista, autocomplete: 'off', spellcheck: false,
      oninput: (e) => {
        escribir(est.cfg, ruta, e.target.value.trim());
        if (typeof ayuda === 'function') ayudaEl.textContent = ayuda(e.target.value.trim());
        alCambiar?.(e.target.value.trim());
      },
    }),
    lista && h('datalist', { id: idLista }, lista.map((v) => h('option', { value: v }))),
    error ? h('div', { class: 'error' }, error) : ayuda && ayudaEl,
  );
}

function selector(etiqueta, ruta, opciones, { ayuda, vacio, ancho, alCambiar } = {}) {
  const error = est.errores[ruta];
  const actual = leer(est.cfg, ruta) ?? '';
  const grupos = opciones.some((o) => o.grupo);
  const opcion = (o) => h('option', { value: o.valor, selected: o.valor === actual }, o.texto);
  const hijos = [];
  if (vacio !== undefined) hijos.push(h('option', { value: '', selected: !actual }, vacio));
  if (actual && !opciones.some((o) => o.valor === actual)) hijos.push(h('option', { value: actual, selected: true }, `${actual} (no encontrado)`));
  if (grupos) {
    for (const g of [...new Set(opciones.map((o) => o.grupo))]) {
      hijos.push(h('optgroup', { label: g }, opciones.filter((o) => o.grupo === g).map(opcion)));
    }
  } else {
    hijos.push(...opciones.map(opcion));
  }
  return h('div', { class: `campo${error ? ' con-error' : ''}${ancho ? ' ancho' : ''}` },
    h('label', {}, etiqueta),
    h('select', { onchange: (e) => { escribir(est.cfg, ruta, e.target.value); alCambiar?.(e.target.value); } }, hijos),
    error ? h('div', { class: 'error' }, error) : ayuda && h('div', { class: 'ayuda' }, ayuda),
  );
}

function segmentado(opciones, actual, alElegir) {
  return h('div', { class: 'segmentado' }, opciones.map(([valor, texto]) => h('button', {
    type: 'button', class: valor === actual ? 'activo' : '', onclick: () => alElegir(valor),
  }, texto)));
}

/** <details> que recuerda si estaba abierto, para que redibujar la pagina no lo cierre. */
const abiertos = new Set();
const desplegable = (clave, attrs, ...hijos) => h('details', {
  ...attrs, open: abiertos.has(clave),
  ontoggle: (e) => (e.target.open ? abiertos.add(clave) : abiertos.delete(clave)),
}, ...hijos);

const opcionesWorkspace = () => (est.workspaces ?? []).map((w) => ({ valor: w.id, texto: w.capacidad ? `${w.nombre}  ·  ${w.capacidad}` : w.nombre }));

/** Solo las conexiones del tipo que pide el campo (las de identidad del workspace primero); si no hay, todas. */
function opcionesConexion(preferido) {
  const todas = est.conexiones ?? [];
  const delTipo = todas.filter((c) => c.tipo.toLowerCase() === preferido.toLowerCase());
  return (delTipo.length ? delTipo : todas)
    .map((c) => ({ valor: c.nombre, texto: [c.nombre, c.tipo, c.credencial].filter(Boolean).join('  ·  '), wi: c.credencial === 'WorkspaceIdentity' }))
    .sort((a, b) => Number(b.wi) - Number(a.wi) || a.valor.localeCompare(b.valor));
}

function pantallaFormulario() {
  const cfg = est.cfg;
  if (!cfg || !est.workspaces) {
    pantalla().append(h('div', { class: 'tarjeta centro' },
      est.errorCarga ? h('div', { class: 'aviso error' }, est.errorCarga) : [h('div', { class: 'girando' }), h('p', { class: 'bajada', style: 'margin-top:14px' }, 'Leyendo tus workspaces y conexiones…')]));
    return;
  }
  const doble = cfg.ambiente === 'DEV_PROD';
  const ops = est.opciones[cfg.workspace_id] ?? {};
  const opsDev = est.opciones[cfg.workspace_id_dev] ?? {};
  const lakehouses = [...new Set([...(ops.lakehouses ?? []), ...(doble ? opsDev.lakehouses ?? [] : [])])];
  const estadoLh = (o, v) => (o.cargando ? 'revisando…' : (o.lakehouses ?? []).includes(v) ? 'existe, se usa' : 'se crea');
  const ayudaLh = (v) => {
    if (!cfg.workspace_id) return '';
    if (doble) return `PROD: ${estadoLh(ops, v)} · DEV: ${cfg.workspace_id_dev ? estadoLh(opsDev, v) : 'elegí el workspace'}.`;
    return ops.cargando ? 'Revisando el workspace…'
      : (ops.lakehouses ?? []).includes(v) ? 'Existe: se usa tal cual (tiene que tener esquemas habilitados).' : 'No existe: se crea con esquemas.';
  };
  const conApp = doble || cfg.app?.instalar !== 'n';
  const rerender = () => render();
  const AYUDA_AMBIENTE = {
    PROD: 'Carga las tablas habilitadas en PROD, en sus horarios. Sin DEV, la app trabaja directamente sobre PROD.',
    DEV: 'Carga las tablas activas en DEV, a demanda. Normalmente usa la app instalada en producción.',
    DEV_PROD: 'Instala los dos en una sola pasada: el integrador en cada workspace y la app en producción, viendo los dos.',
  };

  pantalla().append(
    h('h1', { class: 'titulo' }, 'Configuración de la instalación'),
    h('p', { class: 'bajada' }, 'Completá los datos. Antes de instalar, la revisión te muestra qué se va a hacer y prueba las conexiones; no se aplica nada hasta que lo confirmes. ',
      h('button', { class: 'enlace-boton', onclick: () => irA('requisitos') }, 'Ver los requisitos')),

    h('section', { class: 'tarjeta' },
      h('h2', {}, 'Instalación'),
      h('p', { class: 'sub' }, `Cada instalación guarda sus respuestas para actualizarla después. Carpeta: ${est.carpeta ?? ''}`),
      h('div', { class: 'grilla' },
        h('div', { class: 'campo' },
          h('label', {}, 'Instalación'),
          h('select', {
            onchange: async (e) => { await elegirInstalacion(e.target.value); await abrirFormulario(); },
          },
          h('option', { value: '', selected: est.nueva }, 'Nueva instalación'),
          est.instalaciones.map((n) => h('option', { value: n, selected: n === est.nombre && !est.nueva }, n))),
        ),
        est.nueva
          ? h('div', { class: `campo${est.errores.nombre ? ' con-error' : ''}` },
            h('label', {}, 'Nombre de la instalación'),
            h('input', { type: 'text', value: est.nombre, placeholder: 'empresa-prod', oninput: (e) => { est.nombre = e.target.value.trim().toLowerCase(); } }),
            est.errores.nombre ? h('div', { class: 'error' }, est.errores.nombre) : h('div', { class: 'ayuda' }, 'Minúsculas, números, - y _. Por ejemplo empresa-prod.'))
          : h('div', { class: 'campo' }, h('label', {}, 'Estado'), h('div', { class: 'ayuda', style: 'margin-top:10px' },
            cfg.app_base_datos_id ? 'Ya instalada: se actualiza.' : 'Configurada, todavía sin app enlazada.')),
      ),
    ),

    h('section', { class: 'tarjeta' },
      h('h2', {}, 'Destino'),
      h('p', { class: 'sub' }, 'Un workspace es un ambiente. La app va siempre en el de producción.'),
      h('div', { class: 'grilla' },
        h('div', { class: 'campo ancho' },
          h('label', {}, 'Qué se instala'),
          segmentado([['PROD', 'Solo producción'], ['DEV', 'Solo desarrollo'], ['DEV_PROD', 'Desarrollo y producción']], cfg.ambiente,
            (v) => { cfg.ambiente = v; rerender(); }),
          h('div', { class: 'ayuda' }, AYUDA_AMBIENTE[cfg.ambiente])),
        selector(doble ? 'Workspace de producción (lleva la app)' : 'Workspace', 'workspace_id', opcionesWorkspace(), {
          vacio: 'Elegí el workspace…', ancho: !doble,
          alCambiar: async (v) => { await cargarOpciones(v); rerender(); },
        }),
        doble && selector('Workspace de desarrollo', 'workspace_id_dev', opcionesWorkspace().filter((o) => o.valor !== cfg.workspace_id), {
          vacio: 'Elegí el workspace…',
          alCambiar: async (v) => { await cargarOpciones(v); rerender(); },
        }),
        campo('Carpeta', 'carpeta', { lista: ops.carpetas, ayuda: `Lo nuevo va en subcarpetas 00_despliegue … 06_app${doble ? ', en los dos workspaces' : ''}. Vacío = raíz.` }),
      ),
    ),

    h('section', { class: 'tarjeta' },
      h('h2', {}, 'Lakehouses'),
      h('p', { class: 'sub' }, 'Si existen se usan; si no, se crean. Nunca se borra ni se pisa nada ajeno.'),
      h('div', { class: 'grilla' },
        campo('Bronze', 'lh_bronze', { lista: lakehouses, ayuda: ayudaLh }),
        campo('Silver', 'lh_silver', { lista: lakehouses, ayuda: ayudaLh }),
        campo('Control del integrador', 'lh_control', { lista: lakehouses, ayuda: ayudaLh }),
        campo('Esquema de staging en Bronze', 'schema_staging', { ayuda: 'Donde los extractores dejan cada lote antes de procesarlo.' }),
      ),
    ),

    h('section', { class: 'tarjeta' },
      h('h2', {}, 'Conexiones'),
      h('p', { class: 'sub' }, 'No se crean acá: elegí conexiones que ya existen en Fabric (las crea un administrador, se recomienda autenticadas con el service principal, que necesita permiso User en las dos). La revisión prueba que funcionen.'),
      h('div', { class: 'grilla' },
        selector(doble ? 'Conexión FabricDataPipelines (producción)' : 'Conexión FabricDataPipelines', 'conexion_pipelines', opcionesConexion('FabricDataPipelines'), {
          vacio: 'Elegí la conexión…', ayuda: 'La usa el orquestador para invocar los subpipelines.' }),
        selector(doble ? 'Conexión Notebook (producción)' : 'Conexión Notebook', 'conexion_notebook', opcionesConexion('Notebook'), {
          vacio: 'Elegí la conexión…', ayuda: 'Las notebooks del integrador corren con su identidad.' }),
        doble && selector('Conexión FabricDataPipelines (desarrollo)', 'conexion_pipelines_dev', opcionesConexion('FabricDataPipelines'), {
          vacio: 'La misma que producción', ayuda: 'Solo si DEV usa otra.' }),
        doble && selector('Conexión Notebook (desarrollo)', 'conexion_notebook_dev', opcionesConexion('Notebook'), {
          vacio: 'La misma que producción', ayuda: 'Solo si DEV usa otra.' }),
      ),
    ),

    h('section', { class: 'tarjeta' },
      h('h2', {}, 'Service principal'),
      h('p', { class: 'sub' }, 'Publica y ejecuta los pipelines. Se cargan el Key Vault y los nombres de los secretos, nunca los valores.'),
      h('div', { class: 'grilla' },
        campo('Key Vault', 'sp_kv_url', { placeholder: 'https://mi-kv.vault.azure.net/', ancho: true }),
        campo('Secreto con el client id', 'sp_secreto_client_id'),
        campo('Secreto con el client secret', 'sp_secreto_client_secret'),
        campo('Secreto con el tenant (opcional)', 'sp_secreto_tenant', { ayuda: 'Vacío = el tenant del workspace.' }),
      ),
    ),

    h('section', { class: 'tarjeta' },
      h('h2', {}, 'App del integrador'),
      h('p', { class: 'sub' }, doble
        ? 'Se instala en el workspace de producción y administra los dos ambientes; Monitoreo muestra el log de cada uno.'
        : 'Una sola app por empresa, en el workspace de producción. Desde ahí se administran DEV y PROD.'),
      !doble && h('div', { class: 'campo', style: 'margin-bottom:16px' },
        h('label', {}, '¿Instalar la app en este workspace?'),
        segmentado([['s', 'Sí'], ['n', 'No']], conApp ? 's' : 'n', (v) => { cfg.app.instalar = v; rerender(); })),
      conApp ? seccionApp() : seccionAppExterna(),
    ),

    h('section', { class: 'tarjeta' },
      desplegable('avanzadas', {},
        h('summary', { style: 'cursor:pointer;font-weight:700' }, 'Opciones avanzadas'),
        h('div', { class: 'grilla', style: 'margin-top:16px' },
          campo('Hora del mantenimiento diario', 'hora_mantenimiento', {
            placeholder: '00:00', ancho: true,
            ayuda: 'Todas las noches limpia y compacta las tablas del integrador (solo las dadas de alta en la app): borra de Bronze '
              + 'las cargas más viejas que la retención (siempre conserva la última), compacta y limpia archivos viejos (OPTIMIZE y '
              + 'VACUUM), verifica que las programaciones sean del service principal y recalcula el perfil de cómputo sugerido. '
              + 'Formato HH:mm; vacío = no se programa.',
          }),
          campo('Zona horaria (IANA)', 'zona_horaria'),
          campo('Zona horaria (nombre de Windows)', 'zona_horaria_fabric'),
          h('label', { class: 'ayuda ancho', style: 'display:flex;gap:8px;align-items:center;margin:0' },
            h('input', { type: 'checkbox', checked: cfg.permitir_staging_con_tablas === '1',
              onchange: (e) => { cfg.permitir_staging_con_tablas = e.target.checked ? '1' : '0'; } }),
            'Usar el esquema de staging aunque ya tenga tablas de otro proceso'),
        ),
      ),
    ),
  );

  const errores = Object.keys(est.errores).length;
  const instalada = !est.nueva && (cfg.app_base_datos_id || cfg.app_externa?.workspace_id);
  barra(errores ? `Hay ${errores} ${errores === 1 ? 'dato' : 'datos'} para corregir.` : 'Revisar no cambia nada en Fabric: sube la notebook de despliegue y prueba las conexiones.',
    instalada && h('button', { class: 'boton', onclick: repetirLaPrueba, title: 'Corre solo el mantenimiento en simulación, sin reinstalar' }, 'Repetir solo la prueba'),
    h('button', { class: 'boton primario', onclick: verPlan }, 'Revisar'));
}

function seccionApp() {
  const cfg = est.cfg;
  const marca = cfg.app.marca ??= {};
  const color = (etiqueta, clave, porDefecto) => {
    // Se actualiza en el lugar: volver a dibujar la pagina cerraria el desplegable de la marca.
    const selector = h('input', { type: 'color', value: marca[clave] || porDefecto, disabled: !marca[clave],
      oninput: (e) => { marca[clave] = e.target.value; texto.textContent = e.target.value; actualizarVista(); } });
    const texto = h('span', { class: 'ayuda', style: 'margin:0' }, marca[clave] || 'el de la app');
    return h('div', { class: 'campo' },
      h('label', {}, etiqueta),
      h('div', { class: 'color' },
        h('input', { type: 'checkbox', checked: !!marca[clave], onchange: (e) => {
          marca[clave] = e.target.checked ? selector.value : '';
          selector.disabled = !e.target.checked;
          texto.textContent = marca[clave] || 'el de la app';
          actualizarVista();
        } }),
        selector, texto),
      est.errores[`app.marca.${clave}`] && h('div', { class: 'error' }, est.errores[`app.marca.${clave}`]));
  };
  const archivo = (etiqueta, clave) => h('div', { class: 'campo' },
    h('label', {}, etiqueta),
    h('input', {
      type: 'file', accept: '.png,.svg,.jpg,.jpeg,.ico',
      onchange: (e) => {
        const f = e.target.files[0];
        if (!f) return;
        const lector = new FileReader();
        lector.onload = () => { est.archivos[clave] = { nombre: f.name, datos: lector.result }; actualizarVista(); };
        lector.readAsDataURL(f);
      },
    }),
    h('div', { class: 'ayuda' }, marca[clave] ? `Actual: ${marca[clave]}` : 'PNG o SVG.'));

  return h('div', {},
    h('div', { class: 'grilla' },
      campo('Nombre del item de la app', 'app.nombre_item', { ayuda: 'Si se borró una app con este nombre hace poco, Fabric lo reserva un tiempo.' }),
      campo('Administradores', 'app.admins', { ayuda: 'Emails separados por coma.', alCambiar: actualizarVista }),
      cfg.ambiente !== 'DEV_PROD' && selector('Workspace del otro ambiente (opcional)', 'app.workspace_otro_ambiente', opcionesWorkspace().filter((o) => o.valor !== cfg.workspace_id), {
        vacio: 'Ninguno: Monitoreo muestra solo este ambiente', ancho: true,
        ayuda: 'Para ver en Monitoreo el log del otro ambiente. Se puede agregar después.' }),
    ),
    desplegable('marca', { class: 'extra' },
      h('summary', {}, 'Marca de la empresa (opcional)'),
      vistaPrevia(),
      h('div', { class: 'grilla' },
        campo('Nombre', 'app.marca.nombre', { placeholder: 'Integrador', alCambiar: actualizarVista }),
        campo('Fuente de Google Fonts', 'app.marca.fuente', { placeholder: 'la del sistema', alCambiar: actualizarVista,
          ayuda: 'El nombre exacto, por ejemplo Quicksand o Roboto.' }),
        archivo('Logo', 'logo'),
        archivo('Ícono de la pestaña', 'icono'),
        color('Color primario', 'color_primario', '#1f4e79'),
        color('Color de acento', 'color_acento', '#2e86de'),
        color('Color de texto', 'color_texto', '#1f2937'),
      ),
    ),
  );
}

function seccionAppExterna() {
  const cfg = est.cfg;
  cfg.app_externa ??= { workspace_id: '', nombre_item: 'app_int_integrador' };
  const apps = est.opciones[cfg.app_externa.workspace_id]?.apps ?? [];
  return h('div', { class: 'grilla' },
    selector('Workspace donde está la app de la empresa', 'app_externa.workspace_id', opcionesWorkspace().filter((o) => o.valor !== cfg.workspace_id), {
      vacio: 'Todavía no hay app', ancho: true,
      ayuda: 'Por ejemplo, el de producción para un DEV. El integrador lee sus tablas de la base de esa app.',
      alCambiar: async (v) => { await cargarOpciones(v); render(); },
    }),
    cfg.app_externa.workspace_id && campo('Nombre del item de esa app', 'app_externa.nombre_item', { lista: apps }),
  );
}

async function verPlan() {
  est.errores = {};
  if (est.nueva && !/^[a-z0-9][a-z0-9_-]*$/.test(est.nombre)) est.errores.nombre = 'Elegí un nombre para la instalación.';
  else if (est.nueva && est.instalaciones.includes(est.nombre)) est.errores.nombre = 'Ya existe una instalación con ese nombre.';
  if (Object.keys(est.errores).length) return render();
  try {
    const r = await api('POST', '/api/plan', { nombre: est.nombre, cfg: est.cfg, archivos: est.archivos });
    if (r.errores) {
      est.errores = r.errores;
      render();
      document.querySelector('.con-error')?.scrollIntoView({ block: 'center' });
      return undefined;
    }
    est.eventos = [];
    est.plan = null;
    est.resumen = null;
    est.error = null;
    est.inicio = Date.now();
    return irA('plan');
  } catch (e) {
    return barra(e.message, h('button', { class: 'boton primario', onclick: verPlan }, 'Revisar'));
  }
}

// ---------------------------------------------------------------- Vista previa de la marca

/** Valores por defecto de la app (vite.config.ts) cuando la marca no los define. */
const MARCA_APP = { nombre: 'Integrador', primario: '#1f4e79', acento: '#2e86de', texto: '#1f2937' };
let vista = null;
let fuenteCargada = '';

/** Imagen de la marca: la recien elegida (data URL) o la ya guardada en la instalacion. */
function imagenMarca(clave) {
  if (est.archivos[clave]) return est.archivos[clave].datos;
  const ruta = est.cfg?.app?.marca?.[clave];
  if (!ruta || est.nueva) return '';
  return `/api/marca?nombre=${encodeURIComponent(est.nombre)}&archivo=${encodeURIComponent(clave)}&t=${encodeURIComponent(TOKEN)}`;
}

/** Cabecera de la app como queda con la marca elegida (misma estructura y mezclas de color que Layout.tsx). */
function vistaPrevia() {
  vista = h('div', { class: 'vp' });
  actualizarVista();
  return h('div', { class: 'vp-marco' },
    h('div', { class: 'vp-titulo' }, 'Vista previa de la app'),
    vista);
}

function actualizarVista() {
  if (!vista) return;
  const m = est.cfg?.app?.marca ?? {};
  const nombre = m.nombre || MARCA_APP.nombre;
  const fuente = (m.fuente ?? '').trim();
  if (fuente && fuente !== fuenteCargada && /^[A-Za-z0-9 ]+$/.test(fuente)) {
    fuenteCargada = fuente;
    document.head.append(h('link', { rel: 'stylesheet', href: `https://fonts.googleapis.com/css2?family=${encodeURIComponent(fuente)}:wght@400;600;700&display=swap` }));
  }
  vista.style.setProperty('--p', m.color_primario || MARCA_APP.primario);
  vista.style.setProperty('--a', m.color_acento || MARCA_APP.acento);
  vista.style.setProperty('--t', m.color_texto || MARCA_APP.texto);
  vista.style.setProperty('--f', fuente ? `'${fuente}', ui-sans-serif, system-ui, 'Segoe UI', sans-serif` : "ui-sans-serif, system-ui, 'Segoe UI', sans-serif");
  const logo = imagenMarca('logo');
  const icono = imagenMarca('icono');
  const email = (est.cfg?.app?.admins ?? '').split(',')[0].trim() || 'usuario@empresa.com';
  vista.replaceChildren(
    h('div', { class: 'vp-pestana' },
      icono ? h('img', { src: icono, alt: '' }) : h('span', { class: 'vp-icono' }),
      h('span', {}, nombre)),
    h('div', { class: 'vp-cabecera' },
      h('div', { class: 'vp-fila' },
        h('div', { class: 'vp-izq' },
          logo ? h('img', { src: logo, alt: nombre, class: 'vp-logo' }) : h('span', { class: 'vp-nombre' }, nombre),
          h('span', { class: 'vp-producto' }, 'Integrador')),
        h('div', { class: 'vp-der' },
          h('span', { class: 'vp-admin' }, 'Administrador'),
          h('span', { class: 'vp-email' }, email),
          h('span', { class: 'vp-salir' }, 'Salir'))),
      h('div', { class: 'vp-menu' },
        ['Tablas', 'Nueva tabla', 'Monitoreo', 'Conexiones', 'Orígenes', 'Ambientes'].map((t, i) => h('span', { class: i === 0 ? 'activo' : '' }, t))),
      h('div', { class: 'vp-franja' }, h('div'), h('div'))),
    h('div', { class: 'vp-cuerpo' },
      h('div', {}, h('div', { class: 'vp-h1' }, 'Tablas'), h('div', { class: 'vp-sub' }, 'Tablas registradas en el integrador y estado de su última carga.')),
      h('span', { class: 'vp-boton' }, 'Nueva tabla')),
  );
}

// ---------------------------------------------------------------- Consola de eventos

const consolas = new Set();
function consola() {
  const el = h('div', { class: 'consola' });
  for (const e of est.eventos) agregarLinea(el, e);
  consolas.add(el);
  requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
  return el;
}
function agregarLinea(el, e) {
  if (!['log', 'detalle', 'aviso', 'etapa', 'error'].includes(e.tipo)) return;
  const hora = new Date(e.en).toLocaleTimeString('es-AR', { hour12: false });
  const prefijo = e.tipo === 'etapa' ? `== ${e.texto} ==` : e.tipo === 'aviso' ? `AVISO: ${e.texto}` : e.tipo === 'error' ? `ERROR: ${e.texto}` : e.texto;
  el.append(h('div', { class: `l-${e.tipo}` }, `${hora}  ${prefijo}`));
}

// ---------------------------------------------------------------- 3. Revision

const CLASE_ACCION = (a) => (a === 'conflicto' ? 'conflicto' : a.startsWith('crear') ? 'crear' : a === 'actualizar' ? 'actualizar'
  : a.startsWith('usar existente') ? 'existente' : 'otro');

/**
 * Tiempo esperable del plan segun la capacidad (medido: F32 unos 2 a 3 min; F2 con DEV y PROD en la misma capacidad,
 * unos 8). Las sesiones de Spark arrancan mas lento en capacidades chicas y, si los dos planes comparten capacidad,
 * uno espera al otro.
 */
function estimacionPlan() {
  const ids = [est.cfg?.workspace_id, est.cfg?.ambiente === 'DEV_PROD' ? est.cfg.workspace_id_dev : null].filter(Boolean);
  const caps = ids.map((id) => est.workspaces?.find((w) => w.id === id)?.capacidad ?? '');
  const cus = caps.map((c) => Number(/\(F(\d+)\)$/.exec(c)?.[1] ?? 0)).filter(Boolean);
  const cu = cus.length ? Math.min(...cus) : 0;
  const compartida = caps.length === 2 && caps[0] && caps[0] === caps[1];
  let [min, max] = !cu ? [3, 12] : cu <= 4 ? [4, 7] : cu <= 16 ? [4, 7] : [3, 5];
  if (compartida && cu && cu <= 16) [min, max] = [min * 2, max * 2];
  const motivo = !cu ? 'depende de la capacidad'
    : cu <= 4 ? `capacidad F${cu}: Spark tarda más en arrancar`
      : `capacidad F${cu}`;
  return { max, texto: `Tarda unos ${min} a ${max} minutos (${motivo}${compartida && cu <= 16 ? '; las dos revisiones comparten la capacidad y una espera a la otra' : ''}).` };
}

function pantallaPlan() {
  if (!est.plan) {
    const estimado = estimacionPlan();
    est.planMaxMin = estimado.max;
    pantalla().append(
      h('h1', { class: 'titulo' }, 'Revisando la instalación'),
      h('p', { class: 'bajada' }, `Se sube la notebook de despliegue y se corre en modo revisión: compara con el workspace sin cambiar nada. Después se prueban las conexiones con un pipeline mínimo (un par de minutos más). ${estimado.texto}`),
      h('div', { class: 'tarjeta' },
        h('div', { style: 'display:flex;align-items:center;gap:14px;white-space:nowrap' }, h('div', { class: 'girando' }),
          h('b', {}, 'Revisando el workspace…'), h('span', { class: 'tiempo-plan ayuda' }, '')),
        h('div', { class: 'aviso amarillo demora-plan', hidden: true, style: 'margin:12px 0 0' },
          'Tarda más de lo estimado. Suele ser la capacidad ocupada (otras cargas o sesiones de Spark): la revisión sigue en curso y no hace falta hacer nada.'),
        consola()),
    );
    barra('Podés dejar esta pestaña abierta; la revisión sigue corriendo.', h('button', { class: 'boton', disabled: true }, 'Volver'));
    return;
  }
  const plan = est.plan.plan ?? [];
  const conflictos = plan.filter((p) => p.accion === 'conflicto');
  const cuenta = (c) => plan.filter((p) => CLASE_ACCION(p.accion) === c).length;
  const porAmbiente = plan.some((p) => p.ambiente);
  pantalla().append(
    h('h1', { class: 'titulo' }, conflictos.length ? 'La revisión encontró conflictos' : 'Revisión lista para instalar'),
    h('p', { class: 'bajada' }, `Versión ${est.plan.version} del integrador en ${destinoTexto()}.`),
    conflictos.length
      ? h('div', { class: 'aviso error' }, `Hay ${conflictos.length} ${conflictos.length === 1 ? 'conflicto' : 'conflictos'}: resolvelos y volvé a revisar. No se aplicó nada.`)
      : h('div', { class: 'aviso ok' }, 'Sin conflictos. Revisá lo que se va a hacer y confirmá.'),
    (est.plan.avisos ?? []).length > 0 && h('div', { class: 'aviso amarillo' }, h('b', {}, 'Avisos'), h('ul', {}, est.plan.avisos.map((a) => h('li', {}, a)))),
    h('div', { class: 'tarjeta' },
      h('div', { class: 'resumen-plan' },
        h('span', { class: 'etiqueta crear' }, `${cuenta('crear')} a crear`),
        h('span', { class: 'etiqueta actualizar' }, `${cuenta('actualizar')} a actualizar`),
        h('span', { class: 'etiqueta existente' }, `${cuenta('existente')} existentes`),
        conflictos.length > 0 && h('span', { class: 'etiqueta conflicto' }, `${conflictos.length} ${conflictos.length === 1 ? 'conflicto' : 'conflictos'}`)),
      h('table', { class: 'tabla' },
        h('thead', {}, h('tr', {}, porAmbiente && h('th', {}, 'Ambiente'), h('th', {}, 'Acción'), h('th', {}, 'Tipo'), h('th', {}, 'Objeto'), h('th', {}, 'Detalle'))),
        h('tbody', {}, [...conflictos, ...plan.filter((p) => p.accion !== 'conflicto')].map((p) => h('tr', {},
          porAmbiente && h('td', { class: 'nowrap' }, h('span', { class: 'etiqueta existente' }, p.ambiente ?? '')),
          h('td', { class: 'nowrap' }, h('span', { class: `etiqueta ${CLASE_ACCION(p.accion)}` }, p.accion)),
          h('td', { class: 'nowrap' }, p.tipo),
          h('td', { class: 'mono nowrap' }, p.objeto),
          h('td', { class: 'detalle' }, p.detalle ?? ''))))),
    ),
  );
  const volver = h('button', { class: 'boton', onclick: () => irA('formulario') }, 'Volver a la configuración');
  if (conflictos.length) {
    barra('Corregí los conflictos (en Fabric o en la configuración) y revisá de nuevo.', volver,
      h('button', { class: 'boton primario', onclick: verPlan }, 'Revisar de nuevo'));
    return;
  }
  const prueba = h('label', { class: 'ayuda', style: 'display:flex;gap:6px;align-items:center;margin:0' },
    h('input', { type: 'checkbox', checked: est.primeraVez || est.prueba, disabled: est.primeraVez, onchange: (e) => { est.prueba = e.target.checked; } }),
    est.primeraVez ? 'Prueba de humo al final (siempre en la primera instalación)' : 'Correr la prueba de humo al final');
  barra(prueba, volver, h('button', { class: 'boton primario', onclick: instalar }, 'Instalar'));
}

const nombreWorkspace = (id) => est.workspaces?.find((w) => w.id === id)?.nombre ?? id;
const destinoTexto = () => (est.cfg?.ambiente === 'DEV_PROD'
  ? `${nombreWorkspace(est.cfg.workspace_id)} (PROD) y ${nombreWorkspace(est.cfg.workspace_id_dev)} (DEV)`
  : `${nombreWorkspace(est.cfg?.workspace_id)} (${est.cfg?.ambiente})`);

async function instalar() {
  try {
    await api('POST', '/api/aplicar', { prueba: est.prueba });
    est.inicioAplicar = Date.now();
    irA('instalando');
  } catch (e) {
    barra(e.message, h('button', { class: 'boton', onclick: () => irA('formulario') }, 'Volver a la configuración'));
  }
}

// ---------------------------------------------------------------- 4. Instalacion

/** Inicio de la instalacion y del plan segun los eventos (sirve tambien al recargar la pagina). */
const inicioAplicacion = () => est.eventos.find((e) => e.tipo === 'etapa' && e.texto !== 'Revisión')?.en ?? est.inicioAplicar ?? Date.now();
const inicioPlan = () => est.eventos[0]?.en ?? est.inicio ?? Date.now();

function etapasEsperadas() {
  const doble = est.cfg?.ambiente === 'DEV_PROD';
  const conApp = doble || est.cfg?.app?.instalar !== 'n';
  const lista = [doble ? 'Integrador en PROD y DEV' : 'Integrador'];
  if (conApp) lista.push('App');
  if (conApp && est.primeraVez) lista.push('Enlace con la app y prueba');
  else if (est.prueba) lista.push('Prueba de humo');
  for (const e of est.eventos) if (e.tipo === 'etapa' && e.texto !== 'Revisión' && !lista.includes(e.texto)) lista.push(e.texto);
  return lista;
}

function estadoEtapas() {
  const inicios = est.eventos.filter((e) => e.tipo === 'etapa' && e.texto !== 'Revisión');
  const fin = est.eventos.find((e) => e.tipo === 'fin' || e.tipo === 'error');
  return etapasEsperadas().map((nombre) => {
    const i = inicios.findIndex((e) => e.texto === nombre);
    if (i < 0) return { nombre, estado: 'pendiente' };
    const desde = inicios[i].en;
    const hasta = inicios[i + 1]?.en ?? fin?.en;
    const estado = inicios[i + 1] ? 'hecha' : fin ? (fin.tipo === 'error' ? 'fallida' : 'hecha') : 'activa';
    return { nombre, estado, ms: (hasta ?? Date.now()) - desde };
  });
}

const DESCRIPCION = {
  Integrador: 'Lakehouses, environments, notebooks, pipelines y programación',
  'Integrador en PROD y DEV': 'Lakehouses, environments, notebooks, pipelines y programación, en los dos workspaces en paralelo',
  App: 'Compila y publica la app (la primera vez instala dependencias y despliega dos veces)',
  'Enlace con la app y prueba': 'Shortcuts hacia la base de la app y mantenimiento en simulación',
  'Prueba de humo': 'Mantenimiento en simulación: pipeline, notebooks e identidades',
};

function listaEtapas() {
  return h('ul', { class: 'etapas', id: 'etapas' }, estadoEtapas().map((e, i) => h('li', { class: e.estado },
    h('span', { class: 'punto' }, e.estado === 'hecha' ? '✓' : e.estado === 'fallida' ? '!' : e.estado === 'activa' ? '' : String(i + 1)),
    h('span', { class: 'nombre' }, e.nombre, h('div', { class: 'ayuda', style: 'font-weight:400' }, DESCRIPCION[e.nombre] ?? '')),
    h('span', { class: 'tiempo' }, e.ms !== undefined ? duracion(e.ms) : ''))));
}

function pantallaInstalando() {
  pantalla().append(
    h('h1', { class: 'titulo' }, 'Instalando'),
    h('p', { class: 'bajada' }, 'En una capacidad F32 una instalación nueva tarda unos 20 minutos y una actualización unos 10; en capacidades chicas (F2, F4) bastante más, porque cada paso que usa Spark espera su turno. No cierres esta ventana ni la terminal.'),
    h('div', { class: 'tarjeta' }, listaEtapas()),
    h('div', { class: 'tarjeta' }, h('details', { open: true }, h('summary', { style: 'cursor:pointer;font-weight:700' }, 'Detalle'), consola())),
  );
  barra(`Tiempo transcurrido: ${duracion(Date.now() - inicioAplicacion())}`, h('button', { class: 'boton', disabled: true }, 'Instalando…'));
}

// ---------------------------------------------------------------- 5. Listo / error

function pantallaListo() {
  const r = est.resumen;
  const avisos = r.avisos ?? [];
  const fallidas = (r.pruebas ?? []).filter((p) => !p.ok);
  pantalla().append(
    h('div', { class: 'tarjeta centro' },
      fallidas.length ? h('div', { class: 'exito', style: 'background:var(--aviso-fondo);color:var(--aviso-texto)' }, '!') : h('div', { class: 'exito' }, '✓'),
      h('h1', { class: 'titulo' }, fallidas.length ? 'Instalado, pero la prueba de humo falló' : 'Instalación terminada'),
      h('p', { class: 'bajada', style: 'margin-bottom:0' }, `Integrador v${r.version} en ${destinoTexto()}.`),
      fallidas.length > 0 && resultadoPruebas(r.pruebas),
      h('dl', { class: 'datos' },
        h('dt', {}, 'Instalación'), h('dd', {}, est.nombre),
        h('dt', {}, 'Carpeta'), h('dd', {}, r.carpeta || 'raíz del workspace'),
        h('dt', {}, 'Duración'), h('dd', {}, duracion(est.duracionMs ?? 0)),
        r.app && [h('dt', {}, 'App'), h('dd', {}, h('a', { href: r.app, target: '_blank', rel: 'noopener' }, r.app))]),
      r.app && h('div', { class: 'acciones', style: 'justify-content:center;margin-bottom:22px' },
        h('a', { href: r.app, target: '_blank', rel: 'noopener', class: 'boton primario', style: 'text-decoration:none' }, 'Abrir la app')),
      h('h2', {}, 'Próximos pasos'),
      h('ol', { class: 'siguientes' },
        r.app && h('li', {}, r.ambientes?.length
          ? `Los ambientes ${r.ambientes.join(' y ')} ya quedaron cargados en la app. En Ambientes, apretá Verificar para probar el service principal.`
          : `En la app, Ambientes → ${est.cfg.ambiente === 'DEV_PROD' ? 'PROD y DEV (cada uno con su workspace)' : r.ambiente}: completá el Key Vault y los secretos del service principal y apretá Verificar.`),
        h('li', {}, 'En Conexiones, cargá el nombre lógico de cada origen con el id de su conexión de Fabric.'),
        h('li', {}, 'Dá de alta una tabla, cargala y revisá Monitoreo.'),
        r.app && h('li', {}, 'Compartí la app con los desarrolladores (permiso Run and interact).')),
      avisos.length > 0 && h('div', { class: 'aviso amarillo', style: 'text-align:left' }, h('b', {}, 'Avisos'), h('ul', {}, avisos.map((a) => h('li', {}, a)))),
    ),
  );
  barra(fallidas.length ? 'Todo lo demás quedó instalado. Corregí la causa y repetí solo la prueba.' : 'Para actualizar más adelante, corré el mismo comando y elegí esta instalación.',
    fallidas.length > 0 && h('button', { class: 'boton', onclick: repetirLaPrueba }, 'Repetir la prueba'),
    h('button', { class: 'boton', onclick: () => { est.cfg = null; abrirFormulario(); } }, 'Otra instalación'),
    h('button', { class: 'boton primario', onclick: cerrar }, 'Cerrar el instalador'));
}

/** Resultado de la prueba de humo por ambiente, con la causa y que revisar si fallo. */
function resultadoPruebas(pruebas) {
  return h('div', { class: 'aviso amarillo', style: 'text-align:left;margin-top:18px' },
    h('b', {}, 'Prueba de humo (mantenimiento en simulación)'),
    h('ul', {}, (pruebas ?? []).map((p) => h('li', {}, `${p.ambiente ?? ''}: ${p.ok ? 'OK' : `falló — ${p.error}`}`))),
    (pruebas ?? []).some((p) => !p.ok) && h('p', { style: 'margin:8px 0 0' },
      'Las cargas reales usan el mismo camino (pipeline → notebook), así que hasta que pase van a fallar igual. '
      + 'Lo más común: la conexión Notebook o FabricDataPipelines no autentica, o el service principal no tiene permiso User sobre ellas.'));
}

async function repetirLaPrueba() {
  try {
    await api('POST', '/api/prueba', { nombre: est.nombre });
    est.eventos = [];
    est.probando = true;
    est.pruebas = null;
    irA('prueba');
  } catch (e) {
    barra(e.message, h('button', { class: 'boton', onclick: () => irA(est.resumen ? 'listo' : 'formulario') }, 'Volver'));
  }
}

function pantallaPrueba() {
  if (est.probando || !est.pruebas) {
    pantalla().append(
      h('h1', { class: 'titulo' }, 'Repitiendo la prueba de humo'),
      h('p', { class: 'bajada' }, 'Corre pl_int_mantenimiento en simulación en cada workspace de la instalación: no cambia datos.'),
      h('div', { class: 'tarjeta' },
        h('div', { style: 'display:flex;align-items:center;gap:14px;white-space:nowrap' }, h('div', { class: 'girando' }), h('b', {}, 'Probando…')),
        consola()),
    );
    barra('Podés dejar esta pestaña abierta.', h('button', { class: 'boton', disabled: true }, 'Probando…'));
    return;
  }
  const ok = (est.pruebas ?? []).every((p) => p.ok);
  pantalla().append(
    h('h1', { class: 'titulo' }, ok ? 'La prueba de humo pasó' : 'La prueba de humo sigue fallando'),
    resultadoPruebas(est.pruebas),
    h('div', { class: 'tarjeta' }, h('b', {}, 'Detalle'), consola()),
  );
  barra(ok ? 'La instalación está lista para cargar tablas.' : 'Corregí la causa y repetí la prueba.',
    !ok && h('button', { class: 'boton', onclick: repetirLaPrueba }, 'Repetir la prueba'),
    h('button', { class: 'boton', onclick: () => irA('formulario') }, 'Volver a la configuración'),
    h('button', { class: 'boton primario', onclick: cerrar }, 'Cerrar el instalador'));
}

function pantallaError() {
  pantalla().append(
    h('h1', { class: 'titulo' }, 'La instalación se detuvo'),
    h('div', { class: 'aviso error' }, est.error),
    h('p', { class: 'bajada' }, 'Lo que ya se creó queda en el workspace; volver a revisar es seguro: retoma desde donde quedó.'),
    est.plan && h('div', { class: 'tarjeta' }, listaEtapas()),
    h('div', { class: 'tarjeta' }, h('b', {}, 'Detalle'), consola()),
  );
  barra('Revisá el detalle; si no es claro, copialo y pasalo a soporte.',
    h('button', { class: 'boton', onclick: () => irA('formulario') }, 'Volver a la configuración'),
    h('button', { class: 'boton primario', onclick: verPlan }, 'Revisar de nuevo'));
}

async function cerrar() {
  await api('POST', '/api/salir').catch(() => {});
  document.body.replaceChildren(h('div', { class: 'contenido' }, h('div', { class: 'tarjeta centro' },
    h('h1', { class: 'titulo' }, 'Instalador cerrado'), h('p', { class: 'bajada' }, 'Ya podés cerrar esta pestaña.'))));
}

// ---------------------------------------------------------------- Eventos del servidor

function alEvento(e) {
  est.eventos.push(e);
  for (const el of consolas) {
    if (!el.isConnected) { consolas.delete(el); continue; }
    const abajo = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    agregarLinea(el, e);
    if (abajo) el.scrollTop = el.scrollHeight;
  }
  if (e.tipo === 'plan') {
    est.plan = e.plan;
    est.primeraVez = e.primeraVez;
    if (est.pantalla === 'plan' || est.pantalla === 'sesion') irA('plan');
  } else if (e.tipo === 'fin') {
    est.resumen = e.resumen;
    est.duracionMs = e.duracionMs;
    irA('listo');
  } else if (e.tipo === 'prueba') {
    est.probando = false;
    est.pruebas = e.pruebas;
    // Repetida al terminar una instalacion: vuelve al resumen con el resultado nuevo.
    if (e.resumen) {
      est.resumen = { ...e.resumen, pruebas: e.pruebas };
      irA('listo');
    } else {
      irA('prueba');
    }
  } else if (e.tipo === 'error') {
    est.error = e.texto;
    irA('error');
  } else if (e.tipo === 'etapa' && est.pantalla === 'instalando') {
    document.getElementById('etapas')?.replaceWith(listaEtapas());
  }
}

setInterval(() => {
  if (est.pantalla === 'instalando') {
    document.getElementById('etapas')?.replaceWith(listaEtapas());
    const m = document.querySelector('.barra .mensaje');
    if (m) m.textContent = `Tiempo transcurrido: ${duracion(Date.now() - inicioAplicacion())}`;
  } else if (est.pantalla === 'plan' && !est.plan) {
    const t = document.querySelector('.tiempo-plan');
    if (t) t.textContent = duracion(Date.now() - inicioPlan());
    const demora = document.querySelector('.demora-plan');
    if (demora) demora.hidden = Date.now() - inicioPlan() < (est.planMaxMin ?? 10) * 60_000;
  }
}, 1000);

// ---------------------------------------------------------------- Inicio

async function iniciar() {
  const estado = await api('GET', '/api/estado').catch((e) => ({ error: e.message }));
  if (estado.error) {
    document.getElementById('pantalla').append(h('div', { class: 'aviso error' },
      'No se pudo conectar con el instalador. Abrí el enlace que muestra la terminal (incluye la clave de esta sesión).'));
    return;
  }
  document.getElementById('version').textContent = `v${estado.version}`;
  est.sesion = estado.sesion;
  // Si se recarga la pagina en medio de una ejecucion, se retoma con los eventos que reenvia el servidor.
  if (estado.nombre && estado.fase !== 'inactiva') {
    est.nombre = estado.nombre;
    est.nueva = false;
    est.cfg = (await api('GET', `/api/instalacion?nombre=${encodeURIComponent(estado.nombre)}`)).cfg;
    // La lista de workspaces solo da nombres a la pantalla y es lenta: no se espera.
    api('GET', '/api/workspaces').then((w) => { est.workspaces = w; render(); }).catch(() => {});
    // Las pantallas de resultado (listo, error) se abren con el evento que las origina, al reenviarse.
    est.probando = estado.fase === 'probando';
    est.pantalla = ['probando', 'probado'].includes(estado.fase) ? 'prueba'
      : ['aplicando', 'listo'].includes(estado.fase) ? 'instalando' : 'plan';
  }
  const fuente = new EventSource(`/api/eventos?t=${encodeURIComponent(TOKEN)}`);
  fuente.onmessage = (m) => alEvento(JSON.parse(m.data));
  if (est.pantalla !== 'sesion') return irA(est.pantalla);
  if (est.sesion) requisitosCompletos() ? abrirFormulario() : irA('requisitos');
  else iniciarSesion(false);
}

iniciar();
