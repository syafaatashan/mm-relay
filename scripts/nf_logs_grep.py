import json, os, sys, urllib.request
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
r = urllib.request.Request('https://api.northflank.com/v1/projects/gibran-ai/services/mm-relay/logs', headers=h)
with urllib.request.urlopen(r, timeout=120) as resp:
    j = json.loads(resp.read().decode())
items = sorted((j.get('data') or []), key=lambda x: x.get('ts') or '')
pat = (sys.argv[1] if len(sys.argv) > 1 else 'PERHATIAN|payer|bridging|scratch|akun utama|credit')
last = int(sys.argv[2]) if len(sys.argv) > 2 else 60
print('total log lines:', len(items))
hits = [(it.get('ts') or '', (it.get('log') or '').rstrip()[:200]) for it in items if any(p.lower() in (it.get('log') or '').lower() for p in pat.split('|'))]
for ts, log in hits[-last:]:
    print(ts[:19], log)