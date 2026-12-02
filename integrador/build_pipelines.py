"""Publica los pipelines pl_int_* en el workspace del ambiente (integrador/ambientes/<INT_AMBIENTE>.json).

Se publica como el service principal del ambiente: queda como ultimo en modificar y es con quien corren los pipelines
(multiorigen.md, seccion 14). INT_SP_KV="" publica con la sesion de az del usuario.
"""
import os
import sys

from fab import AMBIENTE, WS, connection_id, create_item, folder_id, list_items, pipeline_definition, update_definition

os.environ.setdefault("INT_SP_KV", AMBIENTE.get("service_principal_kv") or "")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "despliegue"))
from pipelines import construir_pipelines  # noqa: E402

carpeta = folder_id(AMBIENTE["carpeta"])


def publicar(nombre, descripcion, contenido):
    it, estado = create_item(nombre, "DataPipeline", carpeta, definition=pipeline_definition(contenido),
                             description=descripcion)
    if estado == "ya existia":
        update_definition(it["id"], pipeline_definition(contenido))
        estado = "actualizado"
    print(nombre, estado, it["id"])
    return it["id"]


construir_pipelines(
    publicar,
    notebooks={n["displayName"]: n["id"] for n in list_items("Notebook") if n["displayName"].startswith("nb_int_")},
    workspace_id=WS,
    conn_invoke=connection_id(AMBIENTE["conexion_pipelines"]),
    conn_notebook=connection_id(AMBIENTE["conexion_notebook"]) if AMBIENTE.get("conexion_notebook") else None,
    lote=int(os.environ.get("INT_BATCH", "8")),
    reintentos_extraccion=int(os.environ.get("INT_RETRY_EXTRACCION", "2")),
)
