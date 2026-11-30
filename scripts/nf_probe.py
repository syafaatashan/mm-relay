import json, os, urllib.request, urllib.error
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
def req(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
    if data is not None: h['Content-Type'] = 'application/json'
    r = urllib.request.Request('https://api.northflank.com/v1' + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp: return resp.status, resp.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
    except Exception as e: return -1, str(e)
for p in ['/projects/gibran-ai/billing', '/projects/gibran-ai', '/projects/gibran-ai/deployment-plans',
          '/projects/gibran-ai/services', '/billing/deployment-plans', '/projects/gibran-ai/services/gibran-bot/billing']:
    st, txt = req('GET', p)
    print('===', p, '->', st)
    print('  ', txt[:400].replace('\n',' '))
