from fab import *
def run_job(item_id, job_type='RunNotebook', params=None):
    body={'executionData':{'parameters':params}} if params else {}
    st,h,b=req('POST',f'/workspaces/{WS}/items/{item_id}/jobs/instances?jobType={job_type}',body)
    if st!=202: raise RuntimeError(f'{st} {b[:300]}')
    loc=h['Location']; print('job lanzado',loc.split('/')[-1])
    while True:
        time.sleep(15)
        s2,_,b2=req('GET',loc); j=json.loads(b2)
        if j.get('status') in ('Completed','Failed','Cancelled','Deduped'):
            return j
