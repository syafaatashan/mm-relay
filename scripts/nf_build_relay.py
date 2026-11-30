import json, os, urllib.request, urllib.error, time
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
SVC = '/projects/gibran-ai/services/mm-relay'
st, txt = req('PATCH', '/projects/gibran-ai/services/combined/mm-relay', {'disabledCI': False})
print('enable CI ->', st, txt[:120])
time.sleep(2)
st, txt = req('POST', SVC + '/build', {})
print('build ->', st, txt[:200])
t0 = time.time(); last = ''
while time.time() - t0 < 600:
    st3, txt3 = req('GET', SVC)
    d = (json.loads(txt3).get('data') or {}) if st3 == 200 else {}
    b = ((d.get('status') or {}).get('build') or {})
    dep = (d.get('deployment') or {})
    sha = ((dep.get('internal') or {}).get('deployedSHA') or '')
    line = 'build=%s deployed=%s instances=%s dns=%s' % (b.get('status'), sha[:12], dep.get('instances'), ((dep.get('internal') or {}).get('dns') or ''))
    if line != last:
        print('[%4.0fs] %s' % (time.time()-t0, line), flush=True); last = line
    if b.get('status') == 'SUCCESS' and sha:
        print('DEPLOYED', sha[:12]); break
    if b.get('status') in ('FAILED', 'ERROR'):
        print('BUILD GAGAL:', json.dumps(b)[:400]); break
    time.sleep(10)
