import json, os, urllib.request, urllib.error, subprocess, pathlib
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

print('--- cari endpoint secret ---')
for p in ['/projects/gibran-ai/services/combined/mm-relay/secrets',
          '/projects/gibran-ai/services/mm-relay/secrets',
          '/projects/gibran-ai/services/combined/mm-relay/environment',
          '/projects/gibran-ai/services/combined/mm-relay/variables',
          '/projects/gibran-ai/secrets']:
    st, txt = req('GET', p)
    print(' GET', p, '->', st, txt[:160].replace('\n',' '))
    if st == 200: break

print('--- deploy key SSH untuk repo state ---')
keydir = pathlib.Path(r'E:\Minimax Code\Minimax-Cloud\mm-relay\data\nfkey')
keydir.mkdir(parents=True, exist_ok=True)
priv = keydir / 'state_ed25519'
pub = keydir / 'state_ed25519.pub'
if not priv.exists():
    subprocess.run(['ssh-keygen','-t','ed25519','-N','','-C','northflank-mm-relay-state','-f',str(priv)], check=True, capture_output=True)
gtok = subprocess.run(['gh','auth','token'], capture_output=True, text=True).stdout.strip()
r = urllib.request.Request('https://api.github.com/repos/syafaatashan/mm-relay-state/keys',
    data=json.dumps({'title':'northflank-state','key':pub.read_text().strip(),'read_only':False}).encode(),
    method='POST',
    headers={'Authorization':'Bearer '+gtok,'Accept':'application/vnd.github+json','Content-Type':'application/json','User-Agent':'mm-relay'})
try:
    with urllib.request.urlopen(r, timeout=60) as resp:
        print('deploy key state added:', resp.status)
except urllib.error.HTTPError as e:
    print('deploy key state:', e.code, e.read().decode()[:200])
