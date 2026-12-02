# CELL
%run "/nb_int_utils"

# CELL PARAMETERS
modo = "verificar"            # verificar | aplicar | programar
kv_url = ""
secreto_client_id = ""
secreto_client_secret = ""
secreto_tenant = ""           # opcional: si esta vacio se usa el tenant del workspace
prefijos = "pl_int_"          # pipelines que deben quedar a nombre del service principal (separados por coma)
pipeline_programar = ""       # modo programar: id del pipeline a programar (el orquestador)
horas = "[]"                  # modo programar: lista JSON de horas HH:mm; vacia = sin programacion
run_id = ""
trigger_type = "MANUAL"

# CELL
# Identidad de ejecucion (multiorigen.md, seccion 14). Esta notebook corre con la identidad del workspace (WI),
# lee de Key Vault los secretos del service principal (SP) y opera en Fabric como el SP:
#   - verificar: comprueba el secreto, el acceso al workspace y a las conexiones, y los duenios de las programaciones.
#   - aplicar: verificar + republica los pipelines (pasan a correr a demanda como el SP) y recrea las programaciones
#     a nombre del SP (una programacion corre con su duenio).
#   - programar: deja la programacion diaria del orquestador con `horas`, a nombre del SP.
import base64
import time
import requests

PROCESS_NAME = "nb_int_identidad"
API = "https://api.fabric.microsoft.com/v1"
ZONE = "Argentina Standard Time"
MODES = {"verificar", "aplicar", "programar"}
GUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
HOUR_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def _claims(token):
    payload = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))


class Fabric:
    """Cliente minimo de la API de Fabric con un token dado (WI o SP)."""

    def __init__(self, token, who):
        self.headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
        self.who = who

    def call(self, method, path, body=None, ok=(200, 201, 202)):
        url = path if path.startswith("http") else API + path
        r = requests.request(method, url, headers=self.headers, json=body, timeout=120)
        if r.status_code == 202 and r.headers.get("Location") and method == "POST":
            return self._wait(r)
        if r.status_code not in ok:
            raise RuntimeError(f"{self.who}: {method} {path} -> {r.status_code} {r.text[:300]}")
        return r.json() if r.content else {}

    def _wait(self, r):
        loc = r.headers["Location"]
        for _ in range(120):
            time.sleep(int(r.headers.get("Retry-After", 3) or 3))
            r = requests.get(loc, headers=self.headers, timeout=120)
            state = (r.json() if r.content else {}).get("status")
            if state == "Succeeded":
                res = requests.get(loc.rstrip("/") + "/result", headers=self.headers, timeout=120)
                return res.json() if res.status_code == 200 and res.content else {}
            if state in ("Failed", "Undefined"):
                raise RuntimeError(f"{self.who}: operacion fallida {r.text[:300]}")
        raise RuntimeError(f"{self.who}: la operacion no termino a tiempo")

    def pages(self, path):
        out, url = [], path
        while url:
            j = self.call("GET", url)
            out += j.get("value", [])
            url = j.get("continuationUri")
        return out


def sp_token():
    """Token de Fabric del SP. Los secretos se leen con la WI y nunca se imprimen."""
    missing = [n for n, v in (("kv_url", kv_url), ("secreto_client_id", secreto_client_id),
                              ("secreto_client_secret", secreto_client_secret)) if not v.strip()]
    if missing:
        raise ValueError(f"Falta configurar {missing} en la identidad de ejecucion de la app")
    tenant = (notebookutils.credentials.getSecret(kv_url, secreto_tenant) if secreto_tenant.strip()
              else _claims(notebookutils.credentials.getToken("pbi"))["tid"])
    data = {"grant_type": "client_credentials",
            "client_id": notebookutils.credentials.getSecret(kv_url, secreto_client_id),
            "client_secret": notebookutils.credentials.getSecret(kv_url, secreto_client_secret),
            "scope": "https://api.fabric.microsoft.com/.default"}
    r = requests.post(f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token", data=data, timeout=60)
    if r.status_code != 200:
        raise RuntimeError("Key Vault devolvio secretos que Entra ID rechazo (secreto vencido o client id incorrecto): "
                           f"{r.json().get('error_description', '')[:300]}")
    return r.json()["access_token"]


def connection_ids(node):
    """Ids de conexiones referenciadas en la definicion de un pipeline (externalReferences.connection)."""
    found = set()
    if isinstance(node, dict):
        for k, v in node.items():
            if k == "connection" and isinstance(v, str) and GUID_RE.match(v):
                found.add(v.lower())
            else:
                found |= connection_ids(v)
    elif isinstance(node, list):
        for v in node:
            found |= connection_ids(v)
    return found


def decode_definition(definition):
    part = next(p for p in definition["parts"] if p["path"] == "pipeline-content.json")
    return json.loads(base64.b64decode(part["payload"]).decode("utf-8"))


def schedule_owner(s):
    return ((s.get("owner") or {}).get("id") or "").lower()


def daily_schedule(hours):
    """Programacion diaria desde el minuto siguiente por 10 anios. Fabric interpreta las fechas en localTimeZoneId."""
    start = (now_ar() + timedelta(minutes=1)).replace(second=0, microsecond=0)
    end = start.replace(year=start.year + 10)
    return {"enabled": True, "configuration": {
        "type": "Daily", "times": hours, "localTimeZoneId": ZONE,
        "startDateTime": start.strftime("%Y-%m-%dT%H:%M:%S"), "endDateTime": end.strftime("%Y-%m-%dT%H:%M:%S")}}


if modo not in MODES:
    raise ValueError(f"modo invalido: {modo}")
exec_id = str(uuid.uuid4())
start_ts = now_ar()
base_log = dict(execution_id=exec_id, process=PROCESS_NAME, run_id=run_id, trigger_type=trigger_type or "MANUAL")
log_event(layer="MANTENIMIENTO", event_type="INICIO", status="EN_PROCESO", start_time=start_ts,
          detail={"accion": f"identidad_{modo}", "kv_url": kv_url, "secreto_client_id": secreto_client_id,
                  "identidad": current_identity()}, **base_log)

result = {"modo": modo, "avisos": []}
try:
    wi = Fabric(notebookutils.credentials.getToken("pbi"), "identidad del workspace")
    token = sp_token()
    claims = _claims(token)
    sp_oid = claims["oid"].lower()
    result["service_principal"] = {"object_id": sp_oid, "app_id": claims.get("appid")}
    sp = Fabric(token, "service principal")
    ws_path = f"/workspaces/{WORKSPACE_ID}"

    # 1. Acceso al workspace (cualquier rol; publicar exige Contributor o mas y falla en el paso 3 si no lo tiene).
    sp.call("GET", ws_path)
    try:
        roles = wi.pages(f"{ws_path}/roleAssignments")
        role = next((r["role"] for r in roles if (r.get("principal") or {}).get("id", "").lower() == sp_oid), None)
        result["rol_workspace"] = role or "via grupo (no asignado directamente)"
        if role == "Viewer":
            raise RuntimeError("El service principal tiene rol Viewer: necesita Contributor o mas para publicar y ejecutar")
    except RuntimeError as e:
        if "Viewer" in str(e):
            raise
        result["rol_workspace"] = "no se pudo leer"

    # 2. Pipelines alcanzados y conexiones que usan.
    prefixes = tuple(p.strip() for p in prefijos.split(",") if p.strip())
    pipelines = [p for p in wi.pages(f"{ws_path}/dataPipelines") if p["displayName"].startswith(prefixes)]
    definitions, needed = {}, {}
    for p in pipelines:
        d = wi.call("POST", f"{ws_path}/items/{p['id']}/getDefinition")["definition"]
        definitions[p["id"]] = d
        for c in connection_ids(decode_definition(d)):
            needed.setdefault(c, []).append(p["displayName"])
    # Las conexiones de los origenes llegan por parametro desde la app (app_conexion), no estan en la definicion.
    for name, c in read_connections().items():
        if c.get("id_conexion") and GUID_RE.match(c["id_conexion"]):
            needed.setdefault(c["id_conexion"].lower(), []).append(f"app: {name}")
    accessible = {c["id"].lower(): c.get("displayName") for c in sp.pages("/connections")}
    missing = {c: sorted(set(v)) for c, v in needed.items() if c not in accessible}
    result["pipelines"] = len(pipelines)
    result["conexiones"] = {accessible.get(c, c): "OK" for c in needed if c in accessible}
    if missing:
        raise RuntimeError("El service principal no tiene permiso User en las conexiones "
                           f"{sorted(missing)} (las usan {sorted({n for v in missing.values() for n in v})})")

    # 3. Programaciones de los pipelines y de las notebooks del integrador (una programacion corre con su duenio).
    notebooks = [n for n in wi.pages(f"{ws_path}/notebooks") if n["displayName"].startswith("nb_int_")]
    schedules = []
    for item, job_type in [(p, "Pipeline") for p in pipelines] + [(n, "RunNotebook") for n in notebooks]:
        for s in wi.call("GET", f"{ws_path}/items/{item['id']}/jobs/{job_type}/schedules").get("value", []):
            schedules.append({"item": item, "job_type": job_type, "schedule": s})
    foreign = [x for x in schedules if schedule_owner(x["schedule"]) != sp_oid]
    result["programaciones"] = len(schedules)
    result["programaciones_de_otro_duenio"] = [
        {"item": x["item"]["displayName"], "duenio": (x["schedule"].get("owner") or {}).get("id"),
         "habilitada": x["schedule"].get("enabled")} for x in foreign]
    for x in foreign:
        if x["job_type"] == "RunNotebook":
            result["avisos"].append(f"La notebook {x['item']['displayName']} esta programada directamente: corre con el "
                                    "duenio de la programacion. Programar el pipeline que la envuelve.")

    # 4. Cambios.
    if modo == "aplicar":
        for p in pipelines:
            sp.call("POST", f"{ws_path}/items/{p['id']}/updateDefinition", {"definition": definitions[p["id"]]})
        result["pipelines_republicados"] = sorted(p["displayName"] for p in pipelines)
        # Al republicar, Fabric recrea las programaciones del pipeline a nombre de quien publica (con otro id).
        # Por las dudas se vuelven a leer y se recrean las que sigan con otro duenio.
        moved = []
        for p in pipelines:
            base = f"{ws_path}/items/{p['id']}/jobs/Pipeline/schedules"
            for s in wi.call("GET", base).get("value", []):
                if schedule_owner(s) == sp_oid:
                    continue
                sp.call("POST", base, {"enabled": s.get("enabled", True), "configuration": s["configuration"]})
                sp.call("DELETE", f"{base}/{s['id']}", ok=(200, 204, 404))
                moved.append(p["displayName"])
        result["programaciones_recreadas"] = moved
        result["programaciones_de_otro_duenio"] = [x for x in result["programaciones_de_otro_duenio"]
                                                   if not x["item"].startswith(prefixes)]
    elif modo == "programar":
        if not GUID_RE.match(pipeline_programar or ""):
            raise ValueError("pipeline_programar debe ser el id del pipeline a programar")
        target = next((p for p in pipelines if p["id"].lower() == pipeline_programar.lower()), None)
        if target is None:
            raise ValueError("El pipeline a programar no es del integrador (prefijos)")
        hours = sorted(set(json.loads(horas or "[]")))
        bad = [h for h in hours if not HOUR_RE.match(h)]
        if bad:
            raise ValueError(f"Horas invalidas: {bad}")
        base = f"{ws_path}/items/{target['id']}/jobs/Pipeline/schedules"
        existing = sp.call("GET", base).get("value", [])
        keep = next((s for s in existing if schedule_owner(s) == sp_oid), None) if hours else None
        for s in existing:
            if s is not keep:
                sp.call("DELETE", f"{base}/{s['id']}")
        if hours and keep:
            sp.call("PATCH", f"{base}/{keep['id']}", daily_schedule(hours))
            schedule_id = keep["id"]
        elif hours:
            schedule_id = sp.call("POST", base, daily_schedule(hours))["id"]
        else:
            schedule_id = None
        result.update({"pipeline": target["displayName"], "horas": hours, "programacion_id": schedule_id})
    result["estado"] = "OK"
except Exception as e:
    result.update({"estado": "ERROR", "error": str(e)[:1000]})

log_event(layer="MANTENIMIENTO", event_type="FIN", status="OK" if result["estado"] == "OK" else "ERROR",
          start_time=start_ts, end_time=now_ar(), error_message=result.get("error"),
          error_code="IDENTIDAD" if result["estado"] != "OK" else None,
          detail={"accion": f"identidad_{modo}", **result}, **base_log)
refresh_sql_endpoint()
print(json.dumps(result, ensure_ascii=False, indent=1))
if result["estado"] != "OK":
    raise RuntimeError(result["error"])

# CELL
notebookutils.notebook.exit(json.dumps(result, ensure_ascii=False))
