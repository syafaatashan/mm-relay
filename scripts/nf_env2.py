import json, os, urllib.request, urllib.error, subprocess, pathlib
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
env = {
  'NODE_ENV': 'production', 'PORT': '8787',
  'MM_VAULT_FILE': '/data/vault.enc', 'MM_REFRESH_LOCK': '/data/refresh.lock', 'MM_DATA_DIR': '/data',
  'MM_WEB_MODE': '1', 'MM_STATE_REPO': 'syafaatashan/mm-relay-state', 'MINIMAX_TIMEZONE': 'Asia/Makassar',
}
for label, body in [
  ('runtimeEnvironment dict', {'runtimeEnvironment': env}),
  ('envVars list', {'envVars': [{'key': k, 'value': v} for k, v in env.items()]}),
]:
    st, txt = req('PATCH', '/projects/gibran-ai/services/combined/mm-relay', body)
    print(label, '->', st, txt[:160].replace('\n',' '))
    st2, txt2 = req('GET', '/projects/gibran-ai/services/mm-relay')
    try:
        rt = (json.loads(txt2).get('data') or {}).get('runtimeEnvironment')
        print('   runtimeEnvironment sekarang:', json.dumps(rt)[:300])
    except Exception:
        print('   get err')
