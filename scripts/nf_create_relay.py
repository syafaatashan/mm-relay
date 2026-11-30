import json, os, urllib.request, urllib.error, subprocess
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
def req(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
    if data is not None: h['Content-Type'] = 'application/json'
    r = urllib.request.Request('https://api.northflank.com/v1' + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=120) as resp: return resp.status, resp.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
    except Exception as e: return -1, str(e)

# 1) repo kode jadi publik (TIDAK ada rahasia di dalamnya; state tetap privat)
r = subprocess.run(['gh','repo','edit','syafaatashan/mm-relay','--visibility','public','--accept-visibility-change-consequences'], capture_output=True, text=True)
print('repo visibility:', r.returncode, (r.stdout or r.stderr)[:200])

# 2) buat service
payload = {
  'name': 'mm-relay',
  'billing': {'buildPlan': 'nf-compute-400-16', 'deploymentPlan': 'nf-compute-20'},
  'vcsData': {'projectUrl': 'https://github.com/syafaatashan/mm-relay', 'projectType': 'github', 'projectBranch': 'master'},
  'buildSettings': {'type':'docker','dockerfile':{'buildEngine':'buildkit','dockerFilePath':'/Dockerfile','dockerWorkDir':'/','scan':{'enabled':False}},'storage':{'ephemeralStorage':{'storageSize':16384}}},
  'deployment': {'type':'deployment','instances':1,'storage':{'ephemeralStorage':{'storageSize':2048},'shmSize':64},'metadata':{'labels':{},'annotations':{}}},
  'envVars': [
    {'key':'PORT','value':'8787'},
    {'key':'MM_VAULT_FILE','value':'/data/vault.enc'},
    {'key':'MM_REFRESH_LOCK','value':'/data/refresh.lock'},
    {'key':'MM_DATA_DIR','value':'/data'},
    {'key':'MM_WEB_MODE','value':'1'},
    {'key':'MINIMAX_TIMEZONE','value':'Asia/Makassar'},
  ],
  'ports': [{'name':'http','internalPort':8787,'protocol':'HTTP','security':{'policies':[],'credentials':[]},'domains':[],'disableNfDomain':False,'public':True}],
}
st, txt = req('POST', '/projects/gibran-ai/services/combined', payload)
print('CREATE ->', st, txt[:500])
