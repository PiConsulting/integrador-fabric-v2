# CELL PARAMETERS
modo = "plan"                  # plan: muestra lo que haria | aplicar: lo hace (si no hay conflictos) | enlazar: solo
                               # crea los shortcuts a la app y prueba (despues de instalar la app)
paquete = "https://github.com/PiConsulting/integrador-fabric-v2/archive/refs/heads/main.zip"  # zip del repo: URL o ruta abfss://
ambiente = "DEV"               # DEV o PROD
carpeta = "Integrador"         # carpeta del workspace donde van los items nuevos ("" = raiz)
lh_bronze = "lh_bronze"        # lakehouses: si existen se usan tal cual; si no, se crean (con esquemas)
lh_silver = "lh_silver"
lh_control = "lh_int_control"
schema_staging = "stg"
permitir_staging_con_tablas = "0"   # 1 = aceptar un esquema de staging que ya tiene tablas
zona_horaria = "America/Argentina/Buenos_Aires"
zona_horaria_fabric = "Argentina Standard Time"   # la misma zona, con el nombre que usan las programaciones
conexion_pipelines = ""        # conexion FabricDataPipelines existente (obligatoria; se recomienda autenticada con el SP)
conexion_notebook = ""         # conexion Notebook existente (el instalador la exige; vacio: las notebooks corren con la identidad del pipeline)
sp_kv_url = ""                 # service principal que publica y ejecuta los pipelines: Key Vault y NOMBRES de los secretos
sp_secreto_client_id = ""
sp_secreto_client_secret = ""
sp_secreto_tenant = ""         # opcional: vacio = tenant del workspace
app_workspace_id = ""          # SQL Database de la app (para los shortcuts app_*); vacio = se enlaza en otra corrida
app_base_datos_id = ""
hora_mantenimiento = "00:00"   # programacion diaria del mantenimiento (vacio = no programar)
prueba = "1"                   # 1 = al final corre el mantenimiento en simulacion

# CELL
# nb_int_deploy: instala o actualiza el integrador en este workspace (README, seccion Instalacion).
# Reglas: no borra, mueve ni pisa nada ajeno; los lakehouses existentes se usan tal cual; los items del integrador
# que ya existen se actualizan donde estan; lo nuevo va a `carpeta`, ordenado en subcarpetas. Primero arma un plan y
# solo aplica si no hay conflictos. Corre con la identidad de quien la ejecuta; los pipelines y sus programaciones
# se publican como el service principal, porque un pipeline corre como su ultimo modificador y una programacion
# como su duenio.
import base64
import io
import json
import os
import re
import sys
import time
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import notebookutils
import requests

API = "https://api.fabric.microsoft.com/v1"
ONELAKE = "onelake.dfs.fabric.microsoft.com"
PARALELO = 6  # publicaciones simultaneas en la API de Fabric
WS = notebookutils.runtime.context["currentWorkspaceId"]
SUBCARPETAS = {"despliegue": "00_despliegue", "datos": "01_datos", "orquestacion": "02_orquestacion",
               "extractores": "03_extractores", "notebooks": "04_notebooks", "configuracion": "05_configuracion"}
POOLS = {
    "pool_int_small": {"nodeFamily": "MemoryOptimized", "nodeSize": "Small",
                       "autoScale": {"enabled": True, "minNodeCount": 1, "maxNodeCount": 3},
                       "dynamicExecutorAllocation": {"enabled": True, "minExecutors": 1, "maxExecutors": 2}},
    "pool_int_large": {"nodeFamily": "MemoryOptimized", "nodeSize": "Large",
                       "autoScale": {"enabled": True, "minNodeCount": 1, "maxNodeCount": 6},
                       "dynamicExecutorAllocation": {"enabled": True, "minExecutors": 1, "maxExecutors": 5}},
}
ENTORNOS = {  # perfil de computo -> configuracion de Spark del environment
    "env_int_small": {"pool": "pool_int_small", "cores": 4, "memoria": "28g", "max_executors": 2},
    "env_int_medium": {"pool": "Starter Pool", "cores": 8, "memoria": "56g", "max_executors": 9},
    "env_int_large": {"pool": "pool_int_large", "cores": 16, "memoria": "112g", "max_executors": 5},
}
APP_TABLAS = {"app_tabla_ingesta": "TablaIngestas", "app_origen_base_datos": "OrigenBaseDatos",
              "app_origen_archivo": "OrigenArchivos", "app_conexion": "Conexions", "app_horario": "Horarios",
              "app_habilitacion_prod": "HabilitacionProds"}
GUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


class Fabric:
    """Cliente minimo de la API de Fabric con un token (el de quien ejecuta o el del service principal)."""

    def __init__(self, token, quien):
        self.h = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        self.quien = quien

    def call(self, metodo, ruta, cuerpo=None, ok=(200, 201, 202)):
        url = ruta if ruta.startswith("http") else API + ruta
        for intento in range(5):
            r = requests.request(metodo, url, headers=self.h, json=cuerpo, timeout=120)
            if r.status_code == 429:
                time.sleep(int(r.headers.get("Retry-After", 20)))
                continue
            break
        if r.status_code == 202 and r.headers.get("Location") and metodo in ("POST", "PATCH"):
            return self._esperar(r)
        if r.status_code not in ok:
            raise RuntimeError(f"{self.quien}: {metodo} {ruta} -> {r.status_code} {r.text[:400]}")
        return r.json() if r.content else {}

    def _esperar(self, r):
        loc = r.headers["Location"]
        for _ in range(180):
            time.sleep(int(r.headers.get("Retry-After", 3) or 3))
            r = requests.get(loc, headers=self.h, timeout=120)
            estado = (r.json() if r.content else {}).get("status")
            if estado == "Succeeded":
                res = requests.get(loc.rstrip("/") + "/result", headers=self.h, timeout=120)
                return res.json() if res.status_code == 200 and res.content else {}
            if estado in ("Failed", "Undefined"):
                raise RuntimeError(f"{self.quien}: operacion fallida {r.text[:400]}")
        raise RuntimeError(f"{self.quien}: la operacion no termino a tiempo")

    def lista(self, ruta):
        out, url = [], ruta
        while url:
            j = self.call("GET", url)
            out += j.get("value", [])
            url = j.get("continuationUri")
        return out


def claims(token):
    p = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)))


def token_sp():
    """Token de Fabric del service principal, con sus secretos de Key Vault (leidos con la identidad de quien ejecuta)."""
    tenant = (notebookutils.credentials.getSecret(sp_kv_url, sp_secreto_tenant) if sp_secreto_tenant.strip()
              else claims(notebookutils.credentials.getToken("pbi"))["tid"])
    r = requests.post(f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token", timeout=60, data={
        "grant_type": "client_credentials", "scope": "https://api.fabric.microsoft.com/.default",
        "client_id": notebookutils.credentials.getSecret(sp_kv_url, sp_secreto_client_id),
        "client_secret": notebookutils.credentials.getSecret(sp_kv_url, sp_secreto_client_secret)})
    if r.status_code != 200:
        raise RuntimeError(f"Entra ID rechazo los secretos del service principal: {r.json().get('error_description', '')[:300]}")
    return r.json()["access_token"]


def descargar_paquete():
    """Descarga el zip del repo y devuelve la ruta local de su raiz (la carpeta que contiene integrador/)."""
    destino = f"/tmp/integrador_{uuid.uuid4().hex[:8]}"
    if paquete.startswith("http"):
        r = requests.get(paquete, timeout=300)
        r.raise_for_status()
        datos = r.content
    else:
        local = f"file:{destino}.zip"
        notebookutils.fs.cp(paquete, local)
        datos = open(f"{destino}.zip", "rb").read()
    with zipfile.ZipFile(io.BytesIO(datos)) as z:
        z.extractall(destino)
    for raiz, dirs, _ in os.walk(destino):
        if os.path.exists(os.path.join(raiz, "integrador", "despliegue", "pipelines.py")):
            return raiz
    raise RuntimeError("El paquete no tiene integrador/despliegue/pipelines.py: no es un zip del integrador")


# CELL
# ---------- Relevamiento y plan ----------
if modo not in ("plan", "aplicar", "enlazar"):
    raise ValueError("modo debe ser plan, aplicar o enlazar")
if ambiente not in ("DEV", "PROD"):
    raise ValueError("ambiente debe ser DEV o PROD")

usuario = Fabric(notebookutils.credentials.getToken("pbi"), "usuario")
plan, avisos = [], []


def accion(objeto, tipo, que, detalle=""):
    plan.append({"objeto": objeto, "tipo": tipo, "accion": que, "detalle": detalle})


raiz_paquete = descargar_paquete()
sys.path.insert(0, os.path.join(raiz_paquete, "integrador", "despliegue"))
import notebooks as defs_notebooks  # noqa: E402
from pipelines import construir_pipelines, pipeline_definition  # noqa: E402

version = open(os.path.join(raiz_paquete, "VERSION"), encoding="utf-8").read().strip() \
    if os.path.exists(os.path.join(raiz_paquete, "VERSION")) else "sin version"
carpeta_notebooks = os.path.join(raiz_paquete, "integrador", "notebooks")
fuentes = sorted(f[:-3] for f in os.listdir(carpeta_notebooks) if f.endswith(".py"))
print(f"Paquete {paquete} (version {version}): {len(fuentes)} notebooks")

workspace = usuario.call("GET", f"/workspaces/{WS}")
items = usuario.lista(f"/workspaces/{WS}/items")
carpetas = usuario.lista(f"/workspaces/{WS}/folders")
nombre_carpeta = {c["id"]: c["displayName"] for c in carpetas}


def existente(nombre, tipo):
    return next((i for i in items if i["displayName"] == nombre and i["type"] == tipo), None)


def ubicacion(it):
    return nombre_carpeta.get(it.get("folderId"), "raiz del workspace")


# Lakehouses: se usan los existentes (con chequeo) o se crean.
info_lh = {}
for rol, nombre in (("bronze", lh_bronze), ("silver", lh_silver), ("control", lh_control)):
    it = existente(nombre, "Lakehouse")
    if it is None:
        accion(nombre, "Lakehouse", "crear", f"con esquemas, en {SUBCARPETAS['datos']}")
        continue
    props = usuario.call("GET", f"/workspaces/{WS}/lakehouses/{it['id']}").get("properties", {})
    info_lh[rol] = it
    if not props.get("defaultSchema"):
        accion(nombre, "Lakehouse", "conflicto", "no tiene esquemas habilitados (no se pueden activar despues): "
               "usar otro lakehouse o crear uno nuevo con otro nombre")
    else:
        accion(nombre, "Lakehouse", "usar existente", ubicacion(it))

instalacion_previa = False
if "control" in info_lh:
    try:
        notebookutils.fs.ls(f"abfss://{WS}@{ONELAKE}/{info_lh['control']['id']}/Tables/dbo/t_int_log_eventos")
        instalacion_previa = True
    except Exception:
        pass
if "bronze" in info_lh and not instalacion_previa:
    try:
        en_staging = notebookutils.fs.ls(f"abfss://{WS}@{ONELAKE}/{info_lh['bronze']['id']}/Tables/{schema_staging}")
    except Exception:
        en_staging = []
    if en_staging and permitir_staging_con_tablas != "1":
        accion(f"{lh_bronze}.{schema_staging}", "Esquema", "conflicto",
               f"ya tiene {len(en_staging)} tablas de otro proceso: elegir otro schema_staging o "
               "confirmar con permitir_staging_con_tablas = 1")

# Conexiones (las crea un administrador: tienen credenciales).
conexiones = {c.get("displayName"): c for c in usuario.lista("/connections")}
ids_conexion = {}
for param, nombre, obligatoria in (("conexion_pipelines", conexion_pipelines, True),
                                   ("conexion_notebook", conexion_notebook, False)):
    if not nombre.strip():
        if obligatoria:
            accion(param, "Conexion", "conflicto", "falta el nombre de la conexion FabricDataPipelines")
        else:
            avisos.append("Sin conexion_notebook: las notebooks van a correr con la identidad del pipeline (el SP).")
        continue
    c = conexiones.get(nombre)
    if c is None:
        accion(nombre, "Conexion", "conflicto", "no existe o quien ejecuta no tiene permiso sobre ella")
    else:
        ids_conexion[param] = c["id"]
        accion(nombre, "Conexion", "usar existente", (c.get("connectionDetails") or {}).get("type", ""))
wi = workspace.get("workspaceIdentity") or {}
wi_sin_rol = None
if not wi:
    avisos.append("El workspace no tiene identidad (workspace identity): las conexiones con WI no van a funcionar.")
else:
    try:
        roles_ws = usuario.lista(f"/workspaces/{WS}/roleAssignments")
        rol_wi = next((r["role"] for r in roles_ws
                       if (r.get("principal") or {}).get("id", "").lower() == wi["servicePrincipalId"].lower()), None)
        if rol_wi in (None, "Viewer"):
            wi_sin_rol = wi["servicePrincipalId"]
            accion("identidad del workspace", "Identidad", "asignar Contributor",
                   "las notebooks corren con ella y necesitan escribir en los lakehouses")
        else:
            accion("identidad del workspace", "Identidad", "usar existente", f"rol {rol_wi}")
    except Exception:
        avisos.append("No se pudo leer el rol de la identidad del workspace (requiere rol Admin): verificar que tenga "
                      "Contributor.")

# Service principal.
fabric_sp, sp_oid = None, None
if sp_kv_url.strip():
    try:
        tok = token_sp()
        sp_oid = claims(tok)["oid"]
        fabric_sp = Fabric(tok, "service principal")
        try:
            fabric_sp.call("GET", f"/workspaces/{WS}")
        except RuntimeError as e:
            if "403" in str(e) or "404" in str(e):
                raise RuntimeError("el service principal no tiene rol en este workspace: darle Contributor") from None
            raise
        try:
            rol = next((r["role"] for r in usuario.lista(f"/workspaces/{WS}/roleAssignments")
                        if (r.get("principal") or {}).get("id", "").lower() == sp_oid.lower()), "via grupo")
        except Exception:
            rol = "no se pudo leer"
        if rol == "Viewer":
            accion("service principal", "Identidad", "conflicto", "tiene rol Viewer: necesita Contributor o mas")
        else:
            accion("service principal", "Identidad", "usar existente", f"object id {sp_oid}, rol {rol}")
        sin_permiso = [n for n in ids_conexion.values()
                       if n.lower() not in {c["id"].lower() for c in fabric_sp.lista("/connections")}]
        if sin_permiso:
            accion("service principal", "Identidad", "conflicto", f"no tiene permiso User en las conexiones {sin_permiso}")
    except Exception as e:
        accion("service principal", "Identidad", "conflicto", str(e)[:300])
else:
    avisos.append("Sin service principal: los pipelines y la programacion quedan a nombre de quien ejecuta.")

# Pools, environments, variable library, notebooks y pipelines.
pools = {p["name"]: p for p in usuario.lista(f"/workspaces/{WS}/spark/pools")}
try:
    sku = next((c.get("sku", "") for c in usuario.lista("/capacities") if c["id"] == workspace.get("capacityId")), "")
except Exception:
    sku = ""
# F2 y F4 solo admiten pools de 1 nodo: no se crean pools propios (lo confirma aplicar con el limite que da Fabric).
capacidad_chica = sku in ("F2", "F4")
for nombre in POOLS:
    if nombre in pools:
        accion(nombre, "Pool", "usar existente")
    elif capacidad_chica:
        accion(nombre, "Pool", "omitir", f"capacidad {sku}: solo admite pools de 1 nodo; los perfiles usan el Starter Pool")
    else:
        accion(nombre, "Pool", "crear", "se ajusta al maximo de nodos que admita la capacidad" + (f" ({sku})" if sku else ""))
for nombre, cfg in ENTORNOS.items():
    it = existente(nombre, "Environment")
    accion(nombre, "Environment", f"usar existente ({ubicacion(it)})" if it else "crear",
           "" if it else f"pool {'Starter Pool (por defecto del workspace)' if capacidad_chica else cfg['pool']}, "
                         f"en {SUBCARPETAS['configuracion']}")
it = existente("vl_int_config", "VariableLibrary")
accion("vl_int_config", "VariableLibrary", "actualizar" if it else "crear",
       f"{ubicacion(it)}; ambiente {ambiente}" if it else f"ambiente {ambiente}, en {SUBCARPETAS['configuracion']}")
for nombre in fuentes:
    it = existente(nombre, "Notebook")
    accion(nombre, "Notebook", "actualizar" if it else "crear", ubicacion(it) if it else "")
for nombre in ("pl_int_ext_sqlserver", "pl_int_ext_postgresql", "pl_int_ext_adls", "pl_int_ext_azblob", "pl_int_ext_s3",
               "pl_int_ext_sharepoint", "pl_int_procesar_tabla", "pl_int_orquestador", "pl_int_mantenimiento",
               "pl_int_identidad"):
    it = existente(nombre, "DataPipeline")
    accion(nombre, "DataPipeline", "actualizar" if it else "crear", ubicacion(it) if it else "")
if app_workspace_id.strip() and app_base_datos_id.strip():
    accion("shortcuts app_*", "Shortcut", "crear o actualizar", f"en {lh_control}, hacia la base de la app")
else:
    avisos.append("Sin app_workspace_id/app_base_datos_id: no se crean los shortcuts app_* (el integrador no tiene "
                  "de donde leer las tablas hasta enlazar la app con otra corrida).")
if hora_mantenimiento.strip():
    accion("pl_int_mantenimiento", "Programacion", "crear si no hay", f"diaria {hora_mantenimiento} ({zona_horaria_fabric})")

conflictos = [p for p in plan if p["accion"] == "conflicto"]
print(f"\nPLAN ({len(plan)} acciones, {len(conflictos)} conflictos)")
for p in plan:
    print(f"  {p['accion']:<28} {p['tipo']:<16} {p['objeto']:<28} {p['detalle']}")
for a in avisos:
    print("  AVISO:", a)

if modo == "plan" or conflictos:
    if conflictos:
        print("\nHay conflictos: no se aplica nada. Resolverlos y volver a correr.")
    notebookutils.notebook.exit(json.dumps({"estado": "CONFLICTOS" if conflictos else "PLAN", "version": version,
                                            "plan": plan, "avisos": avisos}, ensure_ascii=False))

# CELL
# ---------- Enlace con la app, prueba y registro (los usan aplicar y enlazar) ----------
inicio = datetime.utcnow()
resultado = {}


def correr(item_id, tipo, parametros=None, limite_min=30):
    cuerpo = {"executionData": {"parameters": parametros}} if parametros else {}
    r = requests.post(f"{API}/workspaces/{WS}/items/{item_id}/jobs/instances?jobType={tipo}", headers=usuario.h,
                      json=cuerpo, timeout=60)
    if r.status_code != 202:
        raise RuntimeError(f"No se pudo lanzar el job: {r.status_code} {r.text[:300]}")
    loc = r.headers["Location"]
    for _ in range(limite_min * 4):
        time.sleep(15)
        j = requests.get(loc, headers=usuario.h, timeout=60).json()
        if j.get("status") in ("Completed", "Failed", "Cancelled", "Deduped"):
            return j
    return {"status": "Timeout"}



def enlazar_app(id_control):
    """Shortcuts app_* de lh_control a las tablas de la base de la app."""
    for nombre, tabla in APP_TABLAS.items():
        usuario.call("POST", f"/workspaces/{WS}/items/{id_control}/shortcuts?shortcutConflictPolicy=CreateOrOverwrite",
                     {"path": "Tables/dbo", "name": nombre, "target": {"oneLake": {
                         "workspaceId": app_workspace_id, "itemId": app_base_datos_id, "path": f"Tables/dbo/{tabla}"}}})
    return len(APP_TABLAS)


def probar():
    """Mantenimiento en simulacion: ejercita pipeline, notebooks, identidades y la lectura de las tablas de la app.
    El instalador no la usa (la lanza el mismo despues de esta notebook): aca pide otra sesion de Spark, y en
    capacidades chicas (F2) espera a que esta termine."""
    j = correr(existente("pl_int_mantenimiento", "DataPipeline")["id"], "Pipeline", {"dry_run": "1"})
    return j.get("status")


def terminar(id_control):
    """Registra la instalacion en lh_control y sale con el resultado."""
    fila = [(str(uuid.uuid4()), version, paquete, ambiente, claims(usuario.h["Authorization"][7:]).get("upn", ""),
             inicio, datetime.utcnow(), json.dumps({"modo": modo, "plan": plan, "avisos": avisos, "resultado": resultado},
                                                   ensure_ascii=False))]
    (spark.createDataFrame(fila, "id string, version string, paquete string, ambiente string, instalado_por string, "
                                 "inicio timestamp, fin timestamp, detalle string")
     .write.format("delta").mode("append")
     .save(f"abfss://{WS}@{ONELAKE}/{id_control}/Tables/dbo/t_int_instalacion"))
    print("\nINSTALACION OK", json.dumps(resultado, ensure_ascii=False))
    for a in avisos:
        print("  AVISO:", a)
    notebookutils.notebook.exit(json.dumps({"estado": "OK", "version": version, "resultado": resultado,
                                            "avisos": avisos}, ensure_ascii=False))


if modo == "enlazar":
    control = existente(lh_control, "Lakehouse")
    if control is None or not (app_workspace_id.strip() and app_base_datos_id.strip()):
        raise ValueError("enlazar necesita el integrador instalado y app_workspace_id / app_base_datos_id")
    resultado["shortcuts"] = enlazar_app(control["id"])
    if prueba == "1":
        resultado["prueba"] = probar()
    terminar(control["id"])

# CELL
# ---------- Aplicacion ----------
publicador = fabric_sp or usuario


def id_carpeta(*partes):
    """Id de la carpeta (creandola si falta) bajo `carpeta`."""
    padre = None
    for parte in [p for p in carpeta.split("/") if p] + list(partes):
        c = next((x for x in carpetas if x["displayName"] == parte and x.get("parentFolderId") == padre), None)
        if c is None:
            c = usuario.call("POST", f"/workspaces/{WS}/folders",
                             {"displayName": parte, **({"parentFolderId": padre} if padre else {})})
            carpetas.append(c)
        padre = c["id"]
    return padre


def crear_item(cliente, nombre, tipo, sub, definicion=None, extra=None):
    cuerpo = {"displayName": nombre, "type": tipo, **(extra or {})}
    carpeta_id = id_carpeta(sub)
    if carpeta_id:
        cuerpo["folderId"] = carpeta_id
    if definicion:
        cuerpo["definition"] = definicion
    cliente.call("POST", f"/workspaces/{WS}/items", cuerpo)
    nuevo = next((i for i in cliente.lista(f"/workspaces/{WS}/items?type={tipo}") if i["displayName"] == nombre), None)
    if nuevo is None:
        raise RuntimeError(f"No se encontro {nombre} despues de crearlo")
    items.append(nuevo)
    return nuevo["id"]


def crear_o_actualizar(cliente, nombre, tipo, sub, definicion):
    it = existente(nombre, tipo)
    if it is None:
        return crear_item(cliente, nombre, tipo, sub, definicion)
    cliente.call("POST", f"/workspaces/{WS}/items/{it['id']}/updateDefinition", {"definition": definicion})
    return it["id"]


# Subcarpetas antes de publicar en paralelo (si no, dos hilos podrian crear la misma).
for sub in SUBCARPETAS.values():
    id_carpeta(sub)
# 0. Rol de la identidad del workspace
if wi_sin_rol:
    usuario.call("POST", f"/workspaces/{WS}/roleAssignments",
                 {"principal": {"id": wi_sin_rol, "type": "ServicePrincipal"}, "role": "Contributor"})
    resultado["rol_identidad_workspace"] = "Contributor"
# 1. Lakehouses
for rol, nombre in (("bronze", lh_bronze), ("silver", lh_silver), ("control", lh_control)):
    if rol not in info_lh:
        crear_item(usuario, nombre, "Lakehouse", SUBCARPETAS["datos"], extra={"creationPayload": {"enableSchemas": True}})
id_lh = {rol: existente(n, "Lakehouse")["id"] for rol, n in (("bronze", lh_bronze), ("silver", lh_silver), ("control", lh_control))}

# 2. Variable library (la leen todas las notebooks del integrador)
variables = {"ambiente": ambiente, "lh_control": lh_control, "lh_bronze": lh_bronze, "lh_silver": lh_silver,
             "schema_staging": schema_staging, "zona_horaria": zona_horaria}


def parte(ruta, contenido):
    return {"path": ruta, "payload": base64.b64encode(json.dumps(contenido, indent=2).encode()).decode(),
            "payloadType": "InlineBase64"}


crear_o_actualizar(usuario, "vl_int_config", "VariableLibrary", SUBCARPETAS["configuracion"], {"parts": [
    parte("variables.json", {
        "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/variableLibrary/definition/variables/1.0.0/schema.json",
        "variables": [{"name": k, "type": "String", "value": v} for k, v in variables.items()]}),
    parte("settings.json", {
        "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/variableLibrary/definition/settings/1.0.0/schema.json",
        "valueSetsOrder": []})]})

# 3. Pools y environments (los existentes no se tocan: pueden estar ajustados a mano). El maximo de nodos de un pool
# depende de la capacidad: si Fabric rechaza el pool, se recorta al limite que informa; con limite 1 no se crea y los
# environments quedan con la configuracion por defecto del workspace (Starter Pool), que siempre entra en la capacidad.
def crear_pool(nombre, cfg):
    try:
        return usuario.call("POST", f"/workspaces/{WS}/spark/pools", {"name": nombre, **cfg})
    except RuntimeError as e:
        limite = re.search(r"upper limit: (\d+)", str(e))
        if "SparkSettingsInvalidNodeCount" not in str(e) or not limite:
            raise
        n = int(limite.group(1))
        if n < 2:
            return None
        ajustado = {**cfg, "autoScale": {**cfg["autoScale"], "maxNodeCount": n},
                    "dynamicExecutorAllocation": {**cfg["dynamicExecutorAllocation"],
                                                  "maxExecutors": min(cfg["dynamicExecutorAllocation"]["maxExecutors"], n - 1)}}
        resultado["pools_ajustados"] = {**resultado.get("pools_ajustados", {}), nombre: n}
        return usuario.call("POST", f"/workspaces/{WS}/spark/pools", {"name": nombre, **ajustado})


sin_pool_propio = capacidad_chica
for nombre, cfg in POOLS.items():
    if nombre not in pools and not sin_pool_propio:
        creado = crear_pool(nombre, cfg)
        if creado is None:
            sin_pool_propio = True
        else:
            pools[nombre] = creado
if sin_pool_propio:
    resultado["pools"] = "capacidad chica: los perfiles usan el Starter Pool"
for nombre, cfg in ENTORNOS.items():
    if existente(nombre, "Environment"):
        continue
    env_id = crear_item(usuario, nombre, "Environment", SUBCARPETAS["configuracion"])
    base = f"/workspaces/{WS}/environments/{env_id}"
    if sin_pool_propio:
        # Sin tamanios propios: el Starter Pool usa los que admite la capacidad.
        usuario.call("PATCH", f"{base}/staging/sparkcompute", {
            "instancePool": {"name": "Starter Pool", "type": "Workspace"}, "runtimeVersion": "1.3"})
    else:
        max_ejecutores = cfg["max_executors"]
        if cfg["pool"] in pools and pools[cfg["pool"]].get("dynamicExecutorAllocation"):
            max_ejecutores = min(max_ejecutores, pools[cfg["pool"]]["dynamicExecutorAllocation"].get("maxExecutors") or max_ejecutores)
        usuario.call("PATCH", f"{base}/staging/sparkcompute", {
            "instancePool": {"name": cfg["pool"], "type": "Workspace"},
            "driverCores": cfg["cores"], "driverMemory": cfg["memoria"],
            "executorCores": cfg["cores"], "executorMemory": cfg["memoria"],
            "dynamicExecutorAllocation": {"enabled": True, "minExecutors": 1, "maxExecutors": max_ejecutores},
            "runtimeVersion": "1.3"})
    usuario.call("POST", f"{base}/staging/publish", {})
    for _ in range(120):
        estado = (usuario.call("GET", base).get("properties", {}).get("publishDetails") or {}).get("state", "")
        if estado.lower() in ("success", "failed", "cancelled"):
            break
        time.sleep(10)
    if estado.lower() != "success":
        raise RuntimeError(f"No se pudo publicar el environment {nombre} (estado {estado})")


# 4. Notebooks
def id_por_nombre(nombre, tipo):
    it = existente(nombre, tipo)
    if it is None:
        raise RuntimeError(f"El fuente referencia {tipo} {nombre}, que no existe")
    return it["id"]


def publicar_notebook(nombre):
    with open(os.path.join(carpeta_notebooks, f"{nombre}.py"), encoding="utf-8") as f:
        lista = [(defs_notebooks.resolver_marcadores(src, id_por_nombre), par) for src, par in defs_notebooks.celdas(f.read())]
    defs_notebooks.validar_sintaxis(lista, nombre)
    sub = SUBCARPETAS["extractores"] if nombre.startswith("nb_int_ext_") else SUBCARPETAS["notebooks"]
    return crear_o_actualizar(usuario, nombre, "Notebook", sub,
                              defs_notebooks.notebook_definition(lista, WS, (id_lh["control"], lh_control)))


# Las notebooks no dependen entre si: se publican a la vez.
with ThreadPoolExecutor(max_workers=PARALELO) as ex:
    list(ex.map(publicar_notebook, fuentes))
print("Notebooks publicadas:", len(fuentes))


# 5. Pipelines (como el service principal)
def publicar(nombre, descripcion, contenido):
    sub = SUBCARPETAS["extractores"] if nombre.startswith("pl_int_ext_") else SUBCARPETAS["orquestacion"]
    return crear_o_actualizar(publicador, nombre, "DataPipeline", sub, pipeline_definition(contenido))


ids_pipelines = construir_pipelines(
    publicar, {i["displayName"]: i["id"] for i in items if i["type"] == "Notebook" and i["displayName"].startswith("nb_int_")},
    WS, ids_conexion["conexion_pipelines"], ids_conexion.get("conexion_notebook"), paralelo=PARALELO)
print("Pipelines publicados:", len(ids_pipelines))


# 6. Log del integrador y shortcuts a la base de la app

# En la misma sesion de Spark: lanzarla como job aparte pide otra sesion, y en capacidades chicas (F2) queda en cola
# esperando a esta notebook, que a su vez la espera a ella. useRootDefaultLakehouse: nb_int_setup_control tiene
# lh_int_control como lakehouse por defecto y esta notebook ninguno (se sube antes de crearlo); usa rutas abfss absolutas.
try:
    print(notebookutils.notebook.run("nb_int_setup_control", 1800, {"useRootDefaultLakehouse": True}))
except Exception as e:
    raise RuntimeError(f"nb_int_setup_control fallo: {str(e)[:600]}") from None
if app_workspace_id.strip() and app_base_datos_id.strip():
    resultado["shortcuts"] = enlazar_app(id_lh["control"])

# 7. Programacion del mantenimiento (a nombre del service principal)
if hora_mantenimiento.strip():
    base = f"/workspaces/{WS}/items/{ids_pipelines['pl_int_mantenimiento']}/jobs/Pipeline/schedules"
    if not publicador.call("GET", base).get("value"):
        desde = datetime.utcnow() + timedelta(days=1)
        publicador.call("POST", base, {"enabled": True, "configuration": {
            "type": "Daily", "times": [hora_mantenimiento], "localTimeZoneId": zona_horaria_fabric,
            "startDateTime": desde.strftime("%Y-%m-%dT00:00:00"),
            "endDateTime": (desde + timedelta(days=3650)).strftime("%Y-%m-%dT00:00:00")}})
        resultado["programacion_mantenimiento"] = hora_mantenimiento

# 8. Prueba: mantenimiento en simulacion (necesita los shortcuts de la app)
if prueba == "1" and "shortcuts" in resultado:
    resultado["prueba"] = probar()
elif prueba == "1":
    resultado["prueba"] = "omitida: falta enlazar la app"

# 9. Registro de la instalacion
terminar(id_lh["control"])
