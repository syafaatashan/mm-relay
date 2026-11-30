import json, os, urllib.request, re
cfg = json.load(open(os.path.join(os.environ['USERPROFILE'], '.northflank', 'config.json'), encoding='utf-8'))
ctx = next((c for c in cfg['contexts'] if c['name'] == cfg['current']), cfg['contexts'][0])
h = {'Authorization': 'Bearer ' + ctx['token'], 'Accept': 'application/json'}
for svc in ['gibran-bot', 'mm-relay']:
    r = urllib.request.Request('https://api.northflank.com/v1/projects/gibran-ai/services/' + svc, headers=h)
    with urllib.request.urlopen(r, timeout=60) as resp:
        txt = resp.read().decode()
    d = json.loads(txt).get('data', {})
    print('===', svc, 'keys:', sorted(d.keys()))
    i = txt.find('secrets')
    while i >= 0 and i < len(txt):
        print('   ...', txt[max(0,i-160):i+120].replace('\n',' '))
        i = txt.find('secrets', i+7)
        if i > 0 and txt.count('secrets') > 3: break
    print('   runtimeEnvironment:', json.dumps(d.get('runtimeEnvironment'))[:400])
