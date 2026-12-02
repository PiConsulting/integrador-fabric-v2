"""Notebooks del integrador: lectura del fuente (.py con celdas `# CELL`) y definicion para la API de Fabric.

Lo usan los scripts locales (deploy.py) y la notebook de despliegue (nb_int_deploy).
"""
import ast
import base64
import json
import re

# Lo que depende del workspace se escribe en el fuente como {{id:<Tipo>:<nombre>}} y se reemplaza por el id del item
# con ese nombre al publicar (por ejemplo, el environment por defecto del %%configure de nb_int_procesar_tabla).
MARCADOR = re.compile(r'\{\{id:(\w+):([\w.-]+)\}\}')


def celdas(texto):
    """Lista de (fuente, es_celda_de_parametros) a partir del .py con separadores `# CELL` / `# CELL PARAMETERS`."""
    out, cur = [], None
    for line in texto.splitlines(keepends=True):
        if line.startswith('# CELL'):
            if cur is not None:
                out.append((''.join(cur[1]), cur[0]))
            cur = ('PARAMETERS' in line, [])
        elif cur is not None:
            cur[1].append(line)
    if cur is not None:
        out.append((''.join(cur[1]), cur[0]))
    return out


def resolver_marcadores(fuente, id_de):
    """Reemplaza {{id:Tipo:nombre}} usando id_de(nombre, tipo)."""
    return MARCADOR.sub(lambda m: id_de(m.group(2), m.group(1)), fuente)


def validar_sintaxis(lista_celdas, nombre):
    """Falla si alguna celda de Python no compila (las celdas magic %% y las lineas %run se ignoran)."""
    for fuente, _ in lista_celdas:
        if fuente.lstrip().startswith('%%'):
            continue
        try:
            ast.parse('\n'.join(l for l in fuente.splitlines() if not l.strip().startswith('%')))
        except SyntaxError as e:
            raise ValueError(f'{nombre}: error de sintaxis en la linea {e.lineno}: {e.msg}') from e


def notebook_definition(lista_celdas, workspace_id, default_lakehouse=None):
    """Definicion ipynb de una notebook PySpark. default_lakehouse: (id, nombre) del lakehouse por defecto."""
    meta = {'language_info': {'name': 'python'},
            'kernel_info': {'name': 'synapse_pyspark'},
            'kernelspec': {'name': 'synapse_pyspark', 'display_name': 'Synapse PySpark'},
            'dependencies': {}}
    if default_lakehouse:
        lh_id, lh_name = default_lakehouse
        meta['dependencies']['lakehouse'] = {'default_lakehouse': lh_id, 'default_lakehouse_name': lh_name,
                                             'default_lakehouse_workspace_id': workspace_id,
                                             'known_lakehouses': [{'id': lh_id}]}
    nb = {'nbformat': 4, 'nbformat_minor': 5, 'metadata': meta, 'cells': []}
    for src, params in lista_celdas:
        cell = {'cell_type': 'code', 'source': src.strip('\n').splitlines(keepends=True), 'execution_count': None,
                'outputs': [], 'metadata': {}}
        if params:
            cell['metadata']['tags'] = ['parameters']
        nb['cells'].append(cell)
    payload = base64.b64encode(json.dumps(nb, ensure_ascii=False).encode('utf-8')).decode()
    return {'format': 'ipynb', 'parts': [{'path': 'notebook-content.ipynb', 'payload': payload,
                                          'payloadType': 'InlineBase64'}]}
