import json, os, urllib.request
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
r = urllib.request.Request('https://api.northflank.com/v1/projects/gibran-ai/services/gibran-bot', headers=h)
with urllib.request.urlopen(r, timeout=60) as resp:
    j = json.loads(resp.read().decode())
d = j.get('data', j)
print('runtimeEnvironment =', json.dumps(d.get('runtimeEnvironment'))[:1200])
print()
print('buildConfiguration =', json.dumps(d.get('buildConfiguration'))[:600])
print()
print('buildSource =', json.dumps(d.get('buildSource'))[:400])
