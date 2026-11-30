import json, os, urllib.request
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
r = urllib.request.Request('https://api.northflank.com/v1/projects/gibran-ai/services/gibran-bot', headers=h)
with urllib.request.urlopen(r, timeout=60) as resp:
    j = json.loads(resp.read().decode())
d = j.get('data', j)
keep = ['name','serviceType','billing','buildSettings','deployment','ports','envVars','volumes','secrets','disabledCI','disabledCD']
out = {}
for k in keep:
    if k in d:
        v = d[k]
        if k == 'envVars' and isinstance(v, list):
            v = [{'key': e.get('key'), 'type': e.get('type')} for e in v]
        out[k] = v
print(json.dumps(out, indent=1)[:4000])
