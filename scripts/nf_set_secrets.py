import json, os, urllib.request, urllib.error, subprocess, pathlib, secrets, re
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

# --- token tunnel dari connector (jangan dicetak) ---
ARGS = r'E:/Minimax Code/Minimax-Cloud/bot-workspaces/probe/cf-args-mmtok.json'
r = subprocess.run('mcode-tools connector call connector__cloudflare__execute --args-file "' + ARGS + '"',
                   capture_output=True, text=True, timeout=240, shell=True)
outer = json.loads(r.stdout or '[]')
inner = json.loads(outer[0]['text'])
preview = inner.get('preview') or ''
m = re.search(r'"preview":\s*"([^"]+)', inner.get('preview') or preview)
token = ''
try:
    j = json.loads(inner.get('preview') or '')
    token = j if isinstance(j, str) else ''
except Exception:
    pass
if not token:
    mm = re.search(r'eyJ[A-Za-z0-9+/=]{40,}', r.stdout or '')
    token = mm.group(0) if mm else ''
print('token tunnel didapat len=', len(token))
if not token:
    print('GAGAL ambil token tunnel'); raise SystemExit(1)

# --- nilai secret ---
seed_pass = pathlib.Path(r'E:\Deeseek-Harness\keys\seed_pass.txt').read_text(encoding='utf-8-sig').strip()
ssh_key = pathlib.Path(r'E:\Minimax Code\Minimax-Cloud\mm-relay\data\nfkey\state_ed25519').read_text().strip()
import_key = secrets.token_urlsafe(24)

data = {
  'MM_VAULT_PASSPHRASE': seed_pass,
  'CF_TUNNEL_TOKEN': token,
  'MM_STATE_SSH_KEY': ssh_key,
  'MM_IMPORT_KEY': import_key,
  'MM_STATE_REPO': 'syafaatashan/mm-relay-state',
  'MM_MAIN_INDEX': '0',
}
# simpan import key untuk dipakai laptop nanti
pathlib.Path(r'E:\Minimax Code\Minimax-Cloud\mm-relay\data\import-key.txt').write_text(import_key, encoding='ascii')
print('import key disimpan (len %d)' % len(import_key))

body = {
  'name': 'mm-relay-secrets',
  'description': 'Rahasia mm-relay: passphrase vault, token tunnel, deploy key state repo',
  'tags': [],
  'priority': 10,
  'secretType': 'environment',
  'restrictions': {'restricted': True, 'nfObjects': [{'id': 'mm-relay', 'type': 'service'}], 'tags': [], 'tagMatchCondition': 'or', 'stageIds': []},
  'data': data,
}
st, txt = req('POST', '/projects/gibran-ai/secrets', body)
print('create secrets ->', st, txt[:400])
if st not in (200, 201):
    st2, txt2 = req('PUT', '/projects/gibran-ai/secrets/mm-relay-secrets', body)
    print('PUT secrets ->', st2, txt2[:400])
