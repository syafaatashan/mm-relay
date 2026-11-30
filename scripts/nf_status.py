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
print('ports:', json.dumps(d.get('ports'))[:400])
print('status:', json.dumps(d.get('status'))[:400])
st2, txt2 = req('GET', '/projects/gibran-ai/services/mm-relay/logs')
print('logs status', st2, txt2[:1200])
