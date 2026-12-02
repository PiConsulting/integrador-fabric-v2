"""Crea o actualiza notebooks del integrador en el workspace del ambiente. Uso: python deploy.py nb_int_utils [...]"""
import os
import sys

from fab import AMBIENTE, WS, create_item, folder_id, item_id, update_definition

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "despliegue"))
from notebooks import celdas, notebook_definition, resolver_marcadores, validar_sintaxis  # noqa: E402

CONTROL_LAKEHOUSE = 'lh_int_control'


def deploy(name):
    with open(f'notebooks/{name}.py', encoding='utf-8') as f:
        lista = [(resolver_marcadores(src, item_id), params) for src, params in celdas(f.read())]
    validar_sintaxis(lista, name)
    definition = notebook_definition(lista, WS, (item_id(CONTROL_LAKEHOUSE, 'Lakehouse'), CONTROL_LAKEHOUSE))
    it, status = create_item(name, 'Notebook', folder_id(AMBIENTE['carpeta']), definition=definition)
    if status == 'ya existia':
        update_definition(it['id'], definition)
        status = 'actualizado'
    print(status, name)


if __name__ == '__main__':
    for n in sys.argv[1:]:
        deploy(n)
