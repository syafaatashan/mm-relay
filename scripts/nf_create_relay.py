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

payload = {
  'name': 'mm-relay',
  'billing': {'type': 'free', 'deploymentPlan': 'free'},
  'buildSettings': {
    'type': 'docker',
    'dockerfile': {'dockerFilePath': '/Dockerfile', 'dockerWorkDir': '/'},
    'repository': {'type': 'github', 'owner': 'syafaatashan', 'repo': 'mm-relay', 'branch': 'master'},
  },
  'deployment': {
    'type': 'deployment',
    'instances': 1,
    'runtime': {'type': 'node', 'nodeVersion': '24'},
  },
  'envVars': [
    {'key': 'PORT', 'value': '8787'},
    {'key': 'MM_VAULT_FILE', 'value': '/data/vault.enc'},
    {'key': 'MM_REFRESH_LOCK', 'value': '/data/refresh.lock'},
    {'key': 'MM_WEB_MODE', 'value': '1'},
    {'key': 'MINIMAX_TIMEZONE', 'value': 'Asia/Makassar'},
  ],
  'ports': [{'name': 'http', 'internalPort': 8787, 'protocol': 'HTTP', 'public': True}],
}
st, txt = req('POST', '/projects/gibran-ai/services/combined', payload)
print('POST ->', st)
print(txt[:1500])
