# CELL
# nb_int_ext_sharepoint - extractor del integrador para archivos de SharePoint (CSV y Excel).
# Contrato de extractor (multiorigen.md, seccion 1): reescribe lh_bronze.stg.<tabla_staging> con los datos
# crudos de esta corrida y devuelve filas_leidas / filas_escritas. No escribe log, Bronze ni Silver.
# Lee con Microsoft Graph y un service principal cuyas credenciales estan en Key Vault: la conexion de la app
# guarda solo los NOMBRES de los secretos. Graph acepta secreto (la API de SharePoint exige certificado).
import fnmatch
import io
import json
import re
from datetime import datetime, timezone

import notebookutils
import pandas as pd
import requests
from pyspark.sql.types import StringType, StructField, StructType

# CELL PARAMETERS
table_json = ""     # objeto `tabla` que arma nb_int_orquestacion (incluye `lectura`)

# CELL
GRAPH = "https://graph.microsoft.com/v1.0"
WORKSPACE_ID = notebookutils.runtime.context["currentWorkspaceId"]
# Caracteres que Delta no admite en nombres de columna sin column mapping (mismo criterio que procesar_tabla).
INVALID_DELTA_CHARS = re.compile(r"[ ,;{}()\n\t=]")

table = json.loads(table_json)
read_cfg = table["lectura"]
creds = read_cfg["credenciales"]
staging_path = (f"abfss://{WORKSPACE_ID}@onelake.dfs.fabric.microsoft.com/{table['lh_bronze_id']}"
                f"/Tables/{table['schema_staging']}/{table['tabla_staging']}")


def get_token():
    """Token de Graph con el service principal de Key Vault (los valores nunca se imprimen)."""
    kv = creds["kv_url"]
    tenant = notebookutils.credentials.getSecret(kv, creds["secreto_tenant"])
    data = {
        "grant_type": "client_credentials",
        "client_id": notebookutils.credentials.getSecret(kv, creds["secreto_client_id"]),
        "client_secret": notebookutils.credentials.getSecret(kv, creds["secreto_client_secret"]),
        "scope": "https://graph.microsoft.com/.default",
    }
    r = requests.post(f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token", data=data, timeout=60)
    if r.status_code != 200:
        raise RuntimeError(f"No se pudo obtener el token de Graph: {r.status_code} {r.json().get('error_description', '')[:300]}")
    return r.json()["access_token"]


def graph_get(url, headers):
    r = requests.get(url if url.startswith("http") else GRAPH + url, headers=headers, timeout=120)
    if r.status_code != 200:
        raise RuntimeError(f"Graph {r.status_code} en {url.split('?')[0]}: {r.text[:300]}")
    return r.json()


def list_files(headers):
    """Archivos de la carpeta (sin subcarpetas) que cumplen el patron y la ventana de fecha de modificacion."""
    site_path = read_cfg["contenedor"].strip().strip("/")
    host = graph_get("/sites/root?$select=siteCollection", headers)["siteCollection"]["hostname"]
    site = graph_get(f"/sites/{host}:/{site_path}", headers)
    drive = graph_get(f"/sites/{site['id']}/drive?$select=id,name", headers)
    folder = read_cfg.get("carpeta", "").strip("/")
    url = (f"/drives/{drive['id']}/root:/{folder}:/children" if folder else f"/drives/{drive['id']}/root/children") + "?$top=999"
    pattern = (read_cfg.get("patron_archivo") or "*").lower()
    since = datetime.fromisoformat(read_cfg["modificado_desde"].replace("Z", "+00:00"))
    until = datetime.fromisoformat(read_cfg["modificado_hasta"].replace("Z", "+00:00"))
    files = []
    while url:
        page = graph_get(url, headers)
        for item in page.get("value", []):
            if "file" not in item or not fnmatch.fnmatch(item["name"].lower(), pattern):
                continue
            modified = datetime.fromisoformat(item["lastModifiedDateTime"].replace("Z", "+00:00"))
            if since <= modified < until:
                files.append(item)
        url = page.get("@odata.nextLink")
    print(f"Sitio {site_path} | biblioteca '{drive['name']}' | carpeta '{folder}' | {len(files)} archivos")
    return sorted(files, key=lambda f: f["name"]), folder


def decode_text(content):
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ValueError("No se pudo decodificar el archivo (UTF-8 ni Windows-1252)")


def read_file(content):
    """Lee el archivo con todo como texto (Bronze es crudo). Solo las celdas vacias quedan en nulo."""
    header = 0 if read_cfg.get("con_encabezado", True) else None
    common = dict(dtype=str, header=header, keep_default_na=False, na_values=[""])
    if read_cfg["formato"] == "EXCEL":
        sheet = read_cfg.get("hoja_excel") or 0
        return pd.read_excel(io.BytesIO(content), sheet_name=sheet, **common)
    text = decode_text(content)
    sep = read_cfg.get("delimitador") or ","
    first_line = text.split("\n", 1)[0].strip()
    # Archivos exportados desde Excel pueden traer una primera linea "SEP=," con el separador.
    if first_line.lower().startswith("sep=") and len(first_line) >= 5:
        sep = first_line[4]
        text = text.split("\n", 1)[1] if "\n" in text else ""
    return pd.read_csv(io.StringIO(text), sep=sep, quotechar='"', engine="python", **common)


# CELL
headers = {"Authorization": f"Bearer {get_token()}"}
files, folder = list_files(headers)
frames = []
for f in files:
    r = requests.get(f["@microsoft.graph.downloadUrl"], timeout=600)
    r.raise_for_status()
    pdf = read_file(r.content)
    has_header = read_cfg.get("con_encabezado", True)
    pdf.columns = [str(c) if has_header else f"col_{i + 1}" for i, c in enumerate(pdf.columns)]
    pdf["_archivo_origen"] = f"{folder}/{f['name']}" if folder else f["name"]
    print(f"  {f['name']}: {len(pdf)} filas, {len(pdf.columns) - 1} columnas")
    frames.append(pdf)

rows = 0
if frames:
    pdf_all = pd.concat(frames, ignore_index=True, sort=False)
    pdf_all = pdf_all.astype(object).where(pd.notnull(pdf_all), None)
    rows = len(pdf_all)
    schema = StructType([StructField(c, StringType()) for c in pdf_all.columns])
    df = spark.createDataFrame(pdf_all.values.tolist(), schema)
    use_mapping = any(INVALID_DELTA_CHARS.search(c) for c in df.columns)
    if use_mapping:
        spark.conf.set("spark.databricks.delta.properties.defaults.columnMapping.mode", "name")
    try:
        df.write.format("delta").mode("overwrite").option("overwriteSchema", "true").save(staging_path)
    finally:
        if use_mapping:
            spark.conf.unset("spark.databricks.delta.properties.defaults.columnMapping.mode")
    written = spark.read.format("delta").load(staging_path).count()
    if written != rows:
        raise ValueError(f"Staging tiene {written} filas y se leyeron {rows}")

# Sin archivos nuevos no se toca staging: nb_int_procesar_tabla no lo lee si se informan 0 filas escritas.
notebookutils.notebook.exit(json.dumps({"filas_leidas": rows, "filas_escritas": rows, "archivos": len(files)}))
