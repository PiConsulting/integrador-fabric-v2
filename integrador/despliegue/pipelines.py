"""Definicion de los pipelines del integrador (pl_int_*).

Lo usan los scripts locales (build_pipelines.py) y la notebook de despliegue (nb_int_deploy). No depende de como se
publica: `publicar(nombre, descripcion, definicion)` crea o actualiza el pipeline y devuelve su id. Los pipelines se
publican en orden, porque algunos referencian el id de otro (el orquestador invoca a pl_int_procesar_tabla).
"""
import base64
import json
from concurrent.futures import ThreadPoolExecutor


def pipeline_definition(content):
    """Definicion de un pipeline para la API de Fabric."""
    payload = base64.b64encode(json.dumps(content, ensure_ascii=False, indent=2).encode("utf-8")).decode()
    return {"parts": [{"path": "pipeline-content.json", "payload": payload, "payloadType": "InlineBase64"}]}


def construir_pipelines(publicar, notebooks, workspace_id, conn_invoke, conn_notebook=None, lote=8,
                        reintentos_extraccion=2, paralelo=1):
    """Publica todos los pipelines y devuelve {nombre: id}.

    - notebooks: {nombre: id} de las notebooks nb_int_* del workspace.
    - conn_invoke: id de la conexion FabricDataPipelines (identidad del workspace) para invocar pipelines hijos.
    - conn_notebook: id de la conexion Notebook (identidad del workspace); sin ella, las notebooks corren con la
      identidad del pipeline.
    - paralelo: publicaciones simultaneas (los pipelines que no dependen entre si se publican a la vez).
    - lote: tablas en paralelo en el ForEach del orquestador (Fabric no admite que sea dinamico; 8 segun la prueba
      escalonada, multiorigen.md seccion 7).
    """
    ids = dict(notebooks)
    CONN_INVOKE = conn_invoke
    CONN_NOTEBOOK = conn_notebook
    POLICY = {"timeout": "0.04:00:00", "retry": 0, "retryIntervalInSeconds": 30, "secureOutput": False, "secureInput": False}
    # Extraccion: reescribe staging (idempotente), asi que se reintenta ante cortes de red, del gateway o del origen.
    # Bronze/Silver no se reintentan: un error de datos se repetiria y el log quedaria con corridas duplicadas.
    POLICY_EXTRACCION = {**POLICY, "retry": reintentos_extraccion, "retryIntervalInSeconds": 120}


    def expr(v):
        return {"value": v, "type": "Expression"}


    def p_expr(v):
        return {"value": expr(v), "type": "string"}


    def p_lit(v):
        return {"value": v, "type": "string"}


    def dep(*pares):
        return [{"activity": a, "dependencyConditions": [c]} for a, c in pares]


    def notebook(nombre, nb_id, params, depends=(), policy=POLICY):
        act = {"name": nombre, "type": "TridentNotebook", "dependsOn": dep(*depends), "policy": policy,
               "typeProperties": {"notebookId": nb_id, "workspaceId": workspace_id, "parameters": params}}
        if CONN_NOTEBOOK:
            act["externalReferences"] = {"connection": CONN_NOTEBOOK}
        return act


    def setvar(nombre, var, valor, depends=()):
        return {"name": nombre, "type": "SetVariable", "dependsOn": dep(*depends),
                "policy": {"secureOutput": False, "secureInput": False},
                "typeProperties": {"variableName": var, "value": expr(valor)}}


    def fail(nombre, mensaje, codigo, depends=()):
        return {"name": nombre, "type": "Fail", "dependsOn": dep(*depends),
                "typeProperties": {"message": expr(mensaje), "errorCode": codigo}}


    T = "pipeline().parameters.tabla"
    AR = "convertFromUtc(utcnow(), 'Argentina Standard Time')"

    copy = {
        "name": "Copy origen a staging", "type": "Copy", "dependsOn": [], "policy": POLICY_EXTRACCION,
        "typeProperties": {
            "source": {
                "type": "SqlServerSource",
                "sqlReaderQuery": expr(f"@{T}.query"),
                "queryTimeout": "02:00:00", "partitionOption": "None",
                "datasetSettings": {"annotations": [], "type": "SqlServerTable", "schema": [],
                                    "typeProperties": {"database": expr(f"@{T}.base")},
                                    "externalReferences": {"connection": f"@{T}.id_conexion"}}},
            "sink": {
                "type": "LakehouseTableSink", "tableActionOption": "OverwriteSchema", "partitionOption": "None",
                "datasetSettings": {"annotations": [],
                                    "linkedService": {"name": "lh_bronze", "properties": {
                                        "annotations": [], "type": "Lakehouse",
                                        "typeProperties": {"workspaceId": expr("@pipeline().DataFactory"),
                                                           "artifactId": expr(f"@{T}.lh_bronze_id"),
                                                           "rootFolder": "Tables"}}},
                                    "type": "LakehouseTable", "schema": [],
                                    "typeProperties": {"schema": expr(f"@{T}.schema_staging"),
                                                       "table": expr(f"@{T}.tabla_staging")}}},
            "enableStaging": False,
            # Tolerancia 0: si un valor no entra en el tipo destino, el Copy falla en lugar de truncar.
            "translator": {"type": "TabularTranslator", "typeConversion": True,
                           "typeConversionSettings": {"allowDataTruncation": False, "treatBooleanAsNumber": False}}}}

    # ---------------- Extractores (contrato: multiorigen.md, seccion 1) ----------------
    # Cada extractor recibe el objeto `tabla` del orquestador, reescribe lh_bronze.stg.<tabla_staging>
    # y devuelve filas_leidas / filas_escritas. No escribe log, Bronze ni Silver.


    def retorno(nombre, valores, depends=()):
        return {"name": nombre, "type": "SetVariable", "dependsOn": dep(*depends),
                "policy": {"secureOutput": False, "secureInput": False},
                "typeProperties": {"variableName": "pipelineReturnValue", "setSystemVariable": True,
                                   "value": [{"key": k, "value": {"type": "Expression", "content": v}} for k, v in valores.items()]}}


    def extractor_copy(actividad, sufijo=""):
        """Copy + devolucion de filas + Fail con el error del Copy."""
        n = actividad["name"]
        return [
            actividad,
            retorno(f"Devolver filas{sufijo}", {
                "filas_leidas": f"@string(activity('{n}').output.rowsRead)",
                "filas_escritas": f"@string(activity('{n}').output.rowsCopied)",
            }, [(n, "Succeeded")]),
            fail(f"Falla Copy{sufijo}", f"@activity('{n}').error.message", "COPY_ORIGEN", [(n, "Failed")]),
        ]


    SINK = copy["typeProperties"]["sink"]
    TRADUCTOR_ESTRICTO = copy["typeProperties"]["translator"]

    copy_postgresql = {
        "name": "Copy origen a staging", "type": "Copy", "dependsOn": [], "policy": POLICY_EXTRACCION,
        "typeProperties": {
            "source": {
                "type": "PostgreSqlV2Source",
                "query": expr(f"@{T}.query"),
                "queryTimeout": "02:00:00",
                "datasetSettings": {"annotations": [], "type": "PostgreSqlV2Table", "schema": [], "typeProperties": {},
                                    "externalReferences": {"connection": f"@{T}.id_conexion"}}},
            "sink": SINK, "enableStaging": False, "translator": TRADUCTOR_ESTRICTO}}

    L = f"{T}.lectura"
    FORMATOS = {
        # formato -> (tipo de source, tipo de dataset, propiedades del dataset, formatSettings)
        "JSON": ("JsonSource", "Json", {}, {"type": "JsonReadSettings"}),
        "CSV": ("DelimitedTextSource", "DelimitedText",
                {"columnDelimiter": expr(f"@{L}.delimitador"), "firstRowAsHeader": expr(f"@{L}.con_encabezado"),
                 "quoteChar": "\"", "escapeChar": "\\", "encodingName": "UTF-8"},
                {"type": "DelimitedTextReadSettings"}),
        "PARQUET": ("ParquetSource", "Parquet", {"compressionCodec": "snappy"}, None),
    }


    def copy_archivo(formato, tipo_location, prop_contenedor, tipo_lectura):
        """Copy de archivos de un formato: carpeta/patron con comodines y filtro por fecha de modificacion (UTC)."""
        source_type, dataset_type, props, format_settings = FORMATOS[formato]
        source = {
            "type": source_type,
            # Ruta del archivo de cada fila, para auditoria y para rastrear un dato hasta su archivo.
            "additionalColumns": [{"name": "_archivo_origen", "value": "$$FILEPATH"}],
            "storeSettings": {"type": tipo_lectura, "recursive": True,
                              "wildcardFolderPath": expr(f"@{L}.carpeta"),
                              "wildcardFileName": expr(f"@{L}.patron_archivo"),
                              "modifiedDatetimeStart": expr(f"@{L}.modificado_desde"),
                              "modifiedDatetimeEnd": expr(f"@{L}.modificado_hasta"),
                              "enablePartitionDiscovery": False},
            "datasetSettings": {"annotations": [], "type": dataset_type, "schema": [],
                                "typeProperties": {"location": {"type": tipo_location,
                                                                prop_contenedor: expr(f"@{L}.contenedor")}, **props},
                                "externalReferences": {"connection": f"@{T}.id_conexion"}}}
        if format_settings:
            source["formatSettings"] = format_settings
        return {"name": f"Copy {formato} a staging", "type": "Copy", "dependsOn": [], "policy": POLICY_EXTRACCION,
                "typeProperties": {"source": source, "sink": SINK, "enableStaging": False,
                                   # El orquestador arma el translator (tipos estrictos y, en JSON, mapComplexValuesToString).
                                   "translator": expr(f"@{L}.traductor")}}


    def switch_formato(tipo_location, prop_contenedor, tipo_lectura):
        return {"name": "Segun formato", "type": "Switch", "dependsOn": [],
                "typeProperties": {
                    "on": expr(f"@{L}.formato"),
                    "cases": [{"value": f, "activities": extractor_copy(copy_archivo(f, tipo_location, prop_contenedor, tipo_lectura),
                                                                        f" {f}")}
                              for f in FORMATOS],
                    "defaultActivities": [fail("Formato no soportado", f"@concat('Formato no soportado: ', {L}.formato)",
                                               "FORMATO_ARCHIVO")]}}


    EXTRACTORES = {
        "pl_int_ext_sqlserver": {
            "description": "Extractor del integrador para SQL Server: consulta -> lh_bronze.stg (contrato en multiorigen.md).",
            "activities": extractor_copy(copy),
        },
        # Sin probar contra un origen real: falta crear las conexiones (multiorigen.md, seccion 9).
        "pl_int_ext_postgresql": {
            "description": "Extractor del integrador para PostgreSQL: consulta -> lh_bronze.stg (sin probar).",
            "activities": extractor_copy(copy_postgresql),
        },
        "pl_int_ext_adls": {
            "description": "Extractor del integrador para archivos en ADLS Gen2 (JSON/CSV/Parquet) -> lh_bronze.stg (sin probar).",
            "activities": [switch_formato("AzureBlobFSLocation", "fileSystem", "AzureBlobFSReadSettings")],
        },
        "pl_int_ext_azblob": {
            "description": "Extractor del integrador para archivos en Azure Blob Storage (JSON/CSV/Parquet) -> lh_bronze.stg.",
            "activities": [switch_formato("AzureBlobStorageLocation", "container", "AzureBlobStorageReadSettings")],
        },
        "pl_int_ext_s3": {
            "description": "Extractor del integrador para archivos en Amazon S3 (JSON/CSV/Parquet) -> lh_bronze.stg (sin probar).",
            "activities": [switch_formato("AmazonS3Location", "bucketName", "AmazonS3ReadSettings")],
        },
        # SharePoint se lee con notebook (Microsoft Graph + Key Vault): el conector de Fabric exige certificado o
        # identidad del workspace. La notebook devuelve las filas en su exitValue.
        "pl_int_ext_sharepoint": {
            "description": "Extractor del integrador para archivos de SharePoint (CSV/Excel) via nb_int_ext_sharepoint -> lh_bronze.stg.",
            "activities": [
                notebook("Leer SharePoint", ids["nb_int_ext_sharepoint"], {"table_json": p_expr(f"@string({T})")},
                         policy=POLICY_EXTRACCION),
                retorno("Devolver filas", {
                    "filas_leidas": "@string(json(activity('Leer SharePoint').output.result.exitValue).filas_leidas)",
                    "filas_escritas": "@string(json(activity('Leer SharePoint').output.result.exitValue).filas_escritas)",
                }, [("Leer SharePoint", "Succeeded")]),
                fail("Falla SharePoint", "@activity('Leer SharePoint').error.message", "EXTRACCION_SHAREPOINT",
                     [("Leer SharePoint", "Failed")]),
            ],
        },
    }

    # Los extractores no dependen entre si: se publican a la vez.
    with ThreadPoolExecutor(max_workers=paralelo) as ex:
        futuros = {nombre: ex.submit(publicar, nombre, cuerpo["description"][:250],
                                     {"properties": {**cuerpo, "parameters": {"tabla": {"type": "object"}}}})
                   for nombre, cuerpo in EXTRACTORES.items()}
    ids.update({n: f.result() for n, f in futuros.items()})

    # InvokeFabricPipeline expone el pipelineReturnValue del hijo en output.properties.returnValue.
    # Si un extractor no lo devuelve, llega -1 y la reconciliacion de nb_int_procesar_tabla falla con log.
    EXT = "activity('Extraer origen').output?.properties?.returnValue"


    def filas(clave):
        return p_expr(f"@string(coalesce({EXT}?.{clave}, '-1'))")

    comunes = {
        "table_config_json": p_expr(f"@{T}.cfg_json"),
        "execution_id": p_expr("@variables('id_ejecucion')"),
        "run_id": p_expr("@pipeline().RunId"),
        "parent_run_id": p_expr("@pipeline().parameters.run_id_padre"),
        "process_date": p_expr("@pipeline().parameters.fecha_proceso"),
        "trigger_type": p_expr("@pipeline().parameters.trigger_type"),
    }

    actividades = [
        setvar("Set id_ejecucion", "id_ejecucion", "@guid()"),
        setvar("Set fecha_inicio", "fecha_inicio", f"@formatDateTime({AR}, 'yyyy-MM-ddTHH:mm:ss')"),
        # El orquestador resuelve id_extractor = pl_int_ext_<tipo_origen>: agregar un origen es sumar un pipeline.
        {"name": "Extraer origen", "type": "InvokePipeline",
         "dependsOn": dep(("Set id_ejecucion", "Succeeded"), ("Set fecha_inicio", "Succeeded")), "policy": POLICY,
         "typeProperties": {"waitOnCompletion": True, "operationType": "InvokeFabricPipeline",
                            "pipelineId": expr(f"@{T}.id_extractor"), "workspaceId": workspace_id,
                            "parameters": {"tabla": expr(f"@{T}")}},
         "externalReferences": {"connection": CONN_INVOKE}},
        setvar("Set error extractor", "mensaje_error", "@activity('Extraer origen').error.message", [("Extraer origen", "Failed")]),
        notebook("Procesar tabla", ids["nb_int_procesar_tabla"], {
            **comunes,
            # %%configure de nb_int_procesar_tabla: environment segun perfil_computo
            "environment_id": p_expr(f"@{T}.env_id"),
            "environment_name": p_expr(f"@{T}.env_name"),
            "bronze_start_time": p_expr("@variables('fecha_inicio')"),
            "has_data": p_expr(f"@{T}.contiene_datos"),
            "copy_rows_read": filas("filas_leidas"),
            "copy_rows_written": filas("filas_escritas"),
        }, [("Extraer origen", "Succeeded")]),
        notebook("Registrar error Bronze", ids["nb_int_log_error"], {
            **comunes,
            "start_time": p_expr("@variables('fecha_inicio')"),
            "layer": p_lit("BRONZE"),
            "error_message": p_expr("@coalesce(variables('mensaje_error'), 'Error sin detalle')"),
        }, [("Set error extractor", "Succeeded")]),
        fail("Falla carga", "@variables('mensaje_error')", "CARGA_BRONZE", [("Registrar error Bronze", "Completed")]),
    ]

    pl_tabla = {"properties": {
        "description": "Procesa una tabla del integrador: origen -> staging -> Bronze -> Silver.",
        "activities": actividades,
        "parameters": {"tabla": {"type": "object"}, "run_id_padre": {"type": "string", "defaultValue": ""},
                       "fecha_proceso": {"type": "string"}, "trigger_type": {"type": "string", "defaultValue": "MANUAL"}},
        "variables": {"id_ejecucion": {"type": "String"}, "fecha_inicio": {"type": "String"},
                      "mensaje_error": {"type": "String"}}}}

    ids["pl_int_procesar_tabla"] = publicar("pl_int_procesar_tabla", "Procesa una tabla del integrador (staging, Bronze, Silver)", pl_tabla)

    # ---------------- Orquestador ----------------
    INI = "json(activity('Inicio orquestacion').output.result.exitValue)"
    TRIG = "toLower(pipeline().TriggerType)"
    # Disparo programado: siempre filtra por la hora del disparo (las programaciones no pasan parametros
    # y sin filtro procesaria todas las tablas). Manual: solo si se indica ventana_minutos > 0.
    # El orquestador solo se lanza a mano (portal, API o la app: TriggerType "Manual") o por programacion.
    # Fabric no informa "schedule" en TriggerType de las corridas programadas, asi que todo lo que no es
    # manual se trata como programado: falla cerrado, siempre filtra por horario.
    ES_MANUAL = f"contains({TRIG}, 'manual')"
    POR_HORARIO = f"or(not({ES_MANUAL}), greater(pipeline().parameters.ventana_minutos, 0))"
    HORA_AR = "convertFromUtc(pipeline().TriggerTime, 'Argentina Standard Time')"
    fin_params = lambda resultado: {
        "action": p_lit("FIN"), "run_id": p_expr("@pipeline().RunId"),
        "trigger_type": p_expr("@variables('trigger_type')"), "process_date": p_expr("@variables('fecha_proceso')"),
        "execution_id": p_expr(f"@{INI}.id_ejecucion"), "start_time": p_expr(f"@{INI}.fecha_inicio"),
        "invalid_count": p_expr(f"@string({INI}.invalidas)"), "foreach_result": p_lit(resultado)}


    orq_acts = [
        setvar("Set fecha_proceso", "fecha_proceso", "@formatDateTime(convertFromUtc(pipeline().TriggerTime, 'Argentina Standard Time'), 'yyyy-MM-dd')"),
        setvar("Set trigger_type", "trigger_type", f"@if({ES_MANUAL}, 'MANUAL', 'SCHEDULED')"),
        setvar("Set hora_desde", "hora_desde", f"@if({POR_HORARIO}, formatDateTime({HORA_AR}, 'HH:mm'), '')"),
        setvar("Set hora_hasta", "hora_hasta", f"@if({POR_HORARIO}, formatDateTime(addMinutes({HORA_AR}, sub(max(pipeline().parameters.ventana_minutos, 1), 1)), 'HH:mm'), '')"),
        notebook("Inicio orquestacion", ids["nb_int_orquestacion"], {
            "action": p_lit("INICIO"), "run_id": p_expr("@pipeline().RunId"),
            "trigger_type": p_expr("@variables('trigger_type')"), "process_date": p_expr("@variables('fecha_proceso')"),
            "project": p_expr("@pipeline().parameters.proyecto"), "database": p_expr("@pipeline().parameters.base"),
            "table_ids": p_expr("@pipeline().parameters.id_tablas"),
            "time_from": p_expr("@variables('hora_desde')"), "time_to": p_expr("@variables('hora_hasta')"),
            "raw_trigger_type": p_expr("@pipeline().TriggerType")},
            [("Set fecha_proceso", "Succeeded"), ("Set trigger_type", "Succeeded"), ("Set hora_desde", "Succeeded"), ("Set hora_hasta", "Succeeded")]),
        {"name": "Procesar tablas", "type": "ForEach", "dependsOn": dep(("Inicio orquestacion", "Succeeded")),
         "typeProperties": {"items": expr(f"@{INI}.tablas"), "isSequential": False, "batchCount": lote,
                            "activities": [{
                                "name": "Procesar tabla", "type": "InvokePipeline", "dependsOn": [], "policy": POLICY,
                                "typeProperties": {"waitOnCompletion": True, "operationType": "InvokeFabricPipeline",
                                                   "pipelineId": ids["pl_int_procesar_tabla"], "workspaceId": workspace_id,
                                                   "parameters": {"tabla": expr("@item()"),
                                                                  "run_id_padre": expr("@pipeline().RunId"),
                                                                  "fecha_proceso": expr("@variables('fecha_proceso')"),
                                                                  "trigger_type": expr("@variables('trigger_type')")}},
                                "externalReferences": {"connection": CONN_INVOKE}}]}},
        notebook("Fin orquestacion", ids["nb_int_orquestacion"], fin_params("Succeeded"), [("Procesar tablas", "Succeeded")]),
        notebook("Fin orquestacion con error", ids["nb_int_orquestacion"], fin_params("Failed"), [("Procesar tablas", "Failed")]),
    ]

    pl_orq = {"properties": {
        "description": "Orquestador del integrador: selecciona tablas de la metadata y ejecuta pl_int_procesar_tabla.",
        "activities": orq_acts,
        "parameters": {"proyecto": {"type": "string", "defaultValue": ""}, "base": {"type": "string", "defaultValue": ""},
                       "id_tablas": {"type": "string", "defaultValue": ""},
                       "ventana_minutos": {"type": "int", "defaultValue": 0}},
        "variables": {"fecha_proceso": {"type": "String"}, "trigger_type": {"type": "String"},
                      "hora_desde": {"type": "String"}, "hora_hasta": {"type": "String"}}}}

    pendientes = {"pl_int_orquestador": ("Orquestador del pipeline integrador", pl_orq)}

    # Mantenimiento envuelto en un pipeline: una notebook programada directamente corre con el duenio de la programacion;
    # dentro de un pipeline corre con la identidad del workspace (CONN_NOTEBOOK).
    pl_mant = {"properties": {
        "description": "Mantenimiento nocturno del integrador (retencion de Bronze, OPTIMIZE/VACUUM, metricas de Spark).",
        "activities": [notebook("Mantenimiento", ids["nb_int_mantenimiento"], {
            "dry_run": {"value": expr("@string(pipeline().parameters.dry_run)"), "type": "string"},
            "run_id": p_expr("@pipeline().RunId"),
            "trigger_type": p_expr(f"@if(contains({TRIG}, 'manual'), 'MANUAL', 'SCHEDULED')"),
        })],
        "parameters": {"dry_run": {"type": "string", "defaultValue": "0"}}}}
    pendientes["pl_int_mantenimiento"] = ("Mantenimiento del pipeline integrador", pl_mant)

    # Identidad de ejecucion: la app lo lanza para verificar o cambiar el service principal y para programar el
    # orquestador a nombre del SP (multiorigen.md, seccion 14). La notebook corre con la WI y opera como el SP.
    pl_ident = {"properties": {
        "description": "Verifica o aplica el service principal de ejecucion y programa el orquestador a su nombre.",
        "activities": [notebook("Identidad", ids["nb_int_identidad"], {
            **{k: p_expr(f"@pipeline().parameters.{k}") for k in (
                "modo", "kv_url", "secreto_client_id", "secreto_client_secret", "secreto_tenant", "prefijos",
                "pipeline_programar", "horas")},
            "run_id": p_expr("@pipeline().RunId"),
            "trigger_type": p_expr(f"@if(contains({TRIG}, 'manual'), 'MANUAL', 'SCHEDULED')"),
        })],
        "parameters": {"modo": {"type": "string", "defaultValue": "verificar"},
                       "kv_url": {"type": "string", "defaultValue": ""},
                       "secreto_client_id": {"type": "string", "defaultValue": ""},
                       "secreto_client_secret": {"type": "string", "defaultValue": ""},
                       "secreto_tenant": {"type": "string", "defaultValue": ""},
                       "prefijos": {"type": "string", "defaultValue": "pl_int_"},
                       "pipeline_programar": {"type": "string", "defaultValue": ""},
                       "horas": {"type": "string", "defaultValue": "[]"}}}}
    pendientes["pl_int_identidad"] = ("Identidad de ejecucion del pipeline integrador", pl_ident)
    # Orquestador, mantenimiento e identidad solo dependen de lo ya publicado: van a la vez.
    with ThreadPoolExecutor(max_workers=paralelo) as ex:
        futuros = {n: ex.submit(publicar, n, d, c) for n, (d, c) in pendientes.items()}
    ids.update({n: f.result() for n, f in futuros.items()})
    return {k: v for k, v in ids.items() if k.startswith("pl_int_")}
