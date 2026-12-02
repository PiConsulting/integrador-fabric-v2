import json, os, subprocess, time, base64, urllib.parse, urllib.request, urllib.error

BASE = 'https://api.fabric.microsoft.com/v1'
_DIR = os.path.dirname(os.path.abspath(__file__))


def _load_environment():
    """Ambiente de los scripts: integrador/ambientes/<INT_AMBIENTE>.json. Sin INT_AMBIENTE se usa el unico archivo
    que haya ademas de ejemplo.json. Solo nombres e IDs, nunca secretos."""
    folder = os.path.join(_DIR, 'ambientes')
    name = os.environ.get('INT_AMBIENTE')
    if not name:
        found = [f[:-5] for f in os.listdir(folder) if f.endswith('.json') and f != 'ejemplo.json']
        if len(found) != 1:
            raise RuntimeError(f'Definir INT_AMBIENTE (ambientes disponibles: {found or "ninguno"}). '
                               'Para crear uno, copiar ambientes/ejemplo.json como <nombre>.json.')
        name = found[0]
    path = os.path.join(folder, f'{name}.json')
    if not os.path.exists(path):
        raise RuntimeError(f'No existe {path}. Copiar ambientes/ejemplo.json como {name}.json y completarlo.')
    with open(path, encoding='utf-8') as f:
        return json.load(f)


AMBIENTE = _load_environment()
WS = AMBIENTE['workspace_id']
TENANT = AMBIENTE['tenant_id']
_tok = None


def _kv_secret(vault, name):
    """Lee un secreto de Key Vault con la sesion de az (el valor no se imprime ni se guarda)."""
    out = subprocess.run(f'az keyvault secret show --vault-name {vault} -n {name} --query value -o tsv',
                         capture_output=True, text=True, shell=True)
    if out.returncode != 0:
        raise RuntimeError(f'No se pudo leer el secreto {name} de {vault}: {out.stderr.strip()[:200]}')
    return out.stdout.strip()


def token():
    """Token de la API de Fabric. Con INT_SP_KV=<vault>:<secreto_client_id>:<secreto_client_secret> se autentica como
    el service principal (para publicar en PROD: queda como ultimo en modificar y es quien ejecuta los pipelines).
    Sin esa variable, usa la sesion de az del usuario."""
    global _tok
    if _tok is None:
        sp = os.environ.get('INT_SP_KV')
        if sp:
            vault, sec_id, sec_secret = sp.split(':')
            data = urllib.parse.urlencode({'grant_type': 'client_credentials', 'client_id': _kv_secret(vault, sec_id),
                                           'client_secret': _kv_secret(vault, sec_secret),
                                           'scope': 'https://api.fabric.microsoft.com/.default'}).encode()
            with urllib.request.urlopen(urllib.request.Request(
                    f'https://login.microsoftonline.com/{TENANT}/oauth2/v2.0/token', data=data)) as r:
                _tok = json.loads(r.read())['access_token']
        else:
            _tok = subprocess.run('az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv',
                                  capture_output=True, text=True, shell=True).stdout.strip()
    return _tok


def req(method, url, body=None):
    if not url.startswith('http'):
        url = BASE + url
    r = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                               headers={'Authorization': 'Bearer ' + token(), 'Content-Type': 'application/json'}, method=method)
    try:
        with urllib.request.urlopen(r) as x:
            return x.status, dict(x.headers), x.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def lro(st, h, b):
    if st != 202:
        return st, b
    loc = h.get('Location')
    for _ in range(60):
        time.sleep(int(h.get('Retry-After', 5) or 5))
        s2, h2, b2 = req('GET', loc)
        state = json.loads(b2).get('status') if b2 else None
        if state == 'Succeeded':
            s3, _, b3 = req('GET', loc.rstrip('/') + '/result')
            return (s3, b3) if s3 == 200 else (200, b2)
        if state in ('Failed', 'Undefined'):
            return 500, b2
    return 408, b'timeout'


def b64(s):
    return base64.b64encode(s.encode('utf-8')).decode()


def list_items(type_=None):
    q = f'?type={type_}' if type_ else ''
    url, items = f'/workspaces/{WS}/items{q}', []
    while url:
        st, _, b = req('GET', url)
        if st != 200:
            raise RuntimeError(f'No se pudieron listar los items: {st} {b[:300]}')
        j = json.loads(b)
        items += j.get('value', [])
        url = j.get('continuationUri')
    return items


def find_item(name, type_):
    for x in list_items(type_):
        if x['displayName'] == name:
            return x
    return None


def item_id(name, type_):
    """Id de un item del workspace por nombre; falla si no existe."""
    it = find_item(name, type_)
    if it is None:
        raise RuntimeError(f'No existe el item {type_} {name} en el workspace {WS}')
    return it['id']


def connection_id(name):
    """Id de una conexion de Fabric por nombre (entre las que puede usar la identidad actual)."""
    url, found = '/connections', []
    while url:
        st, _, b = req('GET', url)
        if st != 200:
            raise RuntimeError(f'No se pudieron listar las conexiones: {st} {b[:300]}')
        j = json.loads(b)
        found += [c for c in j.get('value', []) if c.get('displayName') == name]
        url = j.get('continuationUri')
    if len(found) != 1:
        raise RuntimeError(f'Conexion {name}: se encontraron {len(found)} (debe haber exactamente una con ese nombre '
                           'y permiso User para quien publica)')
    return found[0]['id']


def folder_id(path, create=True):
    """Id de una carpeta del workspace por ruta ('a/b'). Crea las que falten si create."""
    st, _, b = req('GET', f'/workspaces/{WS}/folders')
    folders = json.loads(b).get('value', [])
    parent = None
    for part in [p for p in path.split('/') if p]:
        match = next((f for f in folders if f['displayName'] == part and f.get('parentFolderId') == parent), None)
        if match is None:
            if not create:
                raise RuntimeError(f'No existe la carpeta {path}')
            body = {'displayName': part, **({'parentFolderId': parent} if parent else {})}
            st, _, b = req('POST', f'/workspaces/{WS}/folders', body)
            if st not in (200, 201):
                raise RuntimeError(f'No se pudo crear la carpeta {part}: {st} {b[:300]}')
            match = json.loads(b)
            folders.append(match)
        parent = match['id']
    return parent


def create_item(name, type_, folder_id=None, definition=None, creation_payload=None, description=''):
    existing = find_item(name, type_)
    if existing:
        return existing, 'ya existia'
    body = {'displayName': name, 'type': type_, 'description': description}
    if folder_id:
        body['folderId'] = folder_id
    if definition:
        body['definition'] = definition
    if creation_payload:
        body['creationPayload'] = creation_payload
    st, b = lro(*req('POST', f'/workspaces/{WS}/items', body))
    if st not in (200, 201):
        raise RuntimeError(f'create {name}: {st} {b[:500]}')
    return find_item(name, type_), 'creado'


def update_definition(item_id, definition):
    st, b = lro(*req('POST', f'/workspaces/{WS}/items/{item_id}/updateDefinition', {'definition': definition}))
    if st not in (200, 201):
        raise RuntimeError(f'update {item_id}: {st} {b[:500]}')
    return st


def get_definition(item_id, fmt=None):
    q = f'?format={fmt}' if fmt else ''
    st, b = lro(*req('POST', f'/workspaces/{WS}/items/{item_id}/getDefinition{q}', {}))
    return json.loads(b)['definition']


def notebook_definition(cells, default_lakehouse=None):
    """cells: lista de (source, es_parametros)."""
    meta = {'language_info': {'name': 'python'},
            'kernel_info': {'name': 'synapse_pyspark'},
            'kernelspec': {'name': 'synapse_pyspark', 'display_name': 'Synapse PySpark'},
            'dependencies': {}}
    if default_lakehouse:
        lh_id, lh_name = default_lakehouse
        meta['dependencies']['lakehouse'] = {'default_lakehouse': lh_id, 'default_lakehouse_name': lh_name,
                                             'default_lakehouse_workspace_id': WS,
                                             'known_lakehouses': [{'id': lh_id}]}
    nb = {'nbformat': 4, 'nbformat_minor': 5, 'metadata': meta, 'cells': []}
    for src, params in cells:
        cell = {'cell_type': 'code', 'source': src.strip('\n').splitlines(keepends=True), 'execution_count': None,
                'outputs': [], 'metadata': {}}
        if params:
            cell['metadata']['tags'] = ['parameters']
        nb['cells'].append(cell)
    return {'format': 'ipynb', 'parts': [{'path': 'notebook-content.ipynb', 'payload': b64(json.dumps(nb, ensure_ascii=False)), 'payloadType': 'InlineBase64'}]}


def pipeline_definition(content):
    return {'parts': [{'path': 'pipeline-content.json', 'payload': b64(json.dumps(content, ensure_ascii=False, indent=2)), 'payloadType': 'InlineBase64'}]}
