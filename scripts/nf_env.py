import json, os, urllib.request, urllib.error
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
st, txt = req('GET', '/projects/gibran-ai/services/mm-relay')
d = (json.loads(txt).get('data') or {})
rt = d.get('runtimeEnvironment') or {}
print('runtimeEnvironment keys:', sorted(rt.keys()))
print('has passphrase?', 'MM_VAULT_PASSPHRASE' in rt, '| has CF_TUNNEL_TOKEN?', 'CF_TUNNEL_TOKEN' in rt)
st2, txt2 = req('GET', '/projects/gibran-ai/secrets')
for s in (json.loads(txt2).get('data') or {}).get('secrets', []):
    print('secret:', s.get('id'), '| keys:', sorted(s.keys()))
    if s.get('id') == 'mm-relay-secrets':
        print('   has data field?', 'data' in s, '| dataKeys:', sorted((s.get('data') or {}).keys()))
