import json, os, urllib.request
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
r = urllib.request.Request('https://api.northflank.com/v1/projects/gibran-ai/services/mm-relay/logs', headers=h)
with urllib.request.urlopen(r, timeout=120) as resp:
    j = json.loads(resp.read().decode())
items = (j.get('data') or [])
items = sorted(items, key=lambda x: x.get('ts') or '')
for it in items[:60]:
    log = it.get('log') or ''
    log = log.split(' ', 1)[-1] if log.startswith('2026-') else log
    print(log.rstrip()[:220])
