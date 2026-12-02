import ast
import re
import sys

from fab import *

# Marcadores en el fuente de las notebooks que dependen del workspace: {{id:<Tipo>:<nombre>}} se reemplaza por el id
# del item con ese nombre (por ejemplo, el environment por defecto de %%configure).
PLACEHOLDER = re.compile(r'\{\{id:(\w+):([\w.-]+)\}\}')
CONTROL_LAKEHOUSE = 'lh_int_control'


def cells_from(path):
    out = []; cur = None
    for line in open(path, encoding='utf-8').read().splitlines(keepends=True):
        if line.startswith('# CELL'):
            if cur is not None:
                out.append((''.join(cur[1]), cur[0]))
            cur = (('PARAMETERS' in line), [])
        else:
            cur[1].append(line)
    out.append((''.join(cur[1]), cur[0]))
    return out


def resolve_placeholders(src):
    return PLACEHOLDER.sub(lambda m: item_id(m.group(2), m.group(1)), src)


def deploy(name):
    cells = [(resolve_placeholders(src), params) for src, params in cells_from(f'notebooks/{name}.py')]
    for src, _ in cells:
        if src.lstrip().startswith('%%'):
            continue  # celdas magic (%%configure): no son Python
        ast.parse('\n'.join(l for l in src.splitlines() if not l.strip().startswith('%run')))
    definition = notebook_definition(cells, default_lakehouse=(item_id(CONTROL_LAKEHOUSE, 'Lakehouse'), CONTROL_LAKEHOUSE))
    it, status = create_item(name, 'Notebook', folder_id(AMBIENTE['carpeta']), definition=definition)
    if status == 'ya existia':
        update_definition(it['id'], definition)
        status = 'actualizado'
    print(status, name)


if __name__ == '__main__':
    for n in sys.argv[1:]:
        deploy(n)
