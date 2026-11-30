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
st, txt = req('GET', '/projects/gibran-ai/services/gibran-bot')
j = json.loads(txt); d = j.get('data', j)
print('service keys:', sorted(d.keys()))
for k in d:
    if 'vol' in k.lower() or 'secret' in k.lower() or 'variable' in k.lower() or 'mount' in k.lower():
        print(' ', k, '=', json.dumps(d[k])[:500])
# cari referensi volume di seluruh JSON
s = json.dumps(d)
i = s.find('gibran-bot-data')
print('volume mention:', s[max(0,i-260):i+160] if i >= 0 else 'tidak ada')
