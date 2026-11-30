import json, os, urllib.request, urllib.error
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
def req(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
    if data is not None: h['Content-Type'] = 'application/json'
    r = urllib.request.Request('https://api.northflank.com/v1' + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=90) as resp: return resp.status, resp.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
    except Exception as e: return -1, str(e)

body = {'name':'mm-relay-data','mounts':[{'containerMountPath':'/data'}],
        'spec':{'accessMode':'ReadWriteOnce','storageSize':6144,'storageClassName':'nvme'}}
st, txt = req('POST', '/projects/gibran-ai/volumes', body)
print('create volume ->', st, txt[:400])
vol_id = ''
try: vol_id = (json.loads(txt).get('data') or {}).get('id') or ''
except Exception: pass
print('vol_id =', vol_id)
if vol_id:
    for shape, payload in [
      ('volumes', {'volumes':[{'id':vol_id,'name':'data','mountPath':'/data','containerMountPath':'/data'}]}),
      ('deployment.storage.volumes', {'deployment':{'type':'deployment','instances':1,'storage':{'ephemeralStorage':{'storageSize':2048},'shmSize':64,'volumes':[{'id':vol_id,'name':'data','containerMountPath':'/data'}]}}}),
    ]:
        st2, txt2 = req('PATCH', '/projects/gibran-ai/services/combined/mm-relay', payload)
        print('PATCH', shape, '->', st2, txt2[:300].replace('\n',' '))
        if st2 == 200:
            st3, txt3 = req('GET', '/projects/gibran-ai/services/mm-relay')
            print('  mm-relay-data di service?', 'mm-relay-data' in txt3)
            break
