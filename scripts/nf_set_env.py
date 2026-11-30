import json, os, urllib.request, urllib.error, subprocess, pathlib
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
seed_pass = pathlib.Path(r'E:\Deeseek-Harness\keys\seed_pass.txt').read_text(encoding='utf-8-sig').strip()
ssh_key = pathlib.Path(r'E:\Minimax Code\Minimax-Cloud\mm-relay\data\nfkey\state_ed25519').read_text().strip()
import_key = pathlib.Path(r'E:\Minimax Code\Minimax-Cloud\mm-relay\data\import-key.txt').read_text().strip()
ARGS = r'E:/Minimax Code/Minimax-Cloud/bot-workspaces/probe/cf-args-mmtok.json'
r = subprocess.run('mcode-tools connector call connector__cloudflare__execute --args-file "' + ARGS + '"', capture_output=True, text=True, timeout=240, shell=True)
outer = json.loads(r.stdout or '[]'); inner = json.loads(outer[0]['text'])
try: tok = json.loads(inner.get('preview') or '')
except Exception: tok = ''
if not isinstance(tok, str): tok = ''
data = {'MM_VAULT_PASSPHRASE': seed_pass, 'CF_TUNNEL_TOKEN': tok, 'MM_STATE_SSH_KEY': ssh_key,
        'MM_IMPORT_KEY': import_key, 'MM_STATE_REPO': 'syafaatashan/mm-relay-state'}
for label, m, path, body in [
  ('PATCH secrets data', 'PATCH', '/projects/gibran-ai/secrets/mm-relay-secrets', {'data': data}),
  ('PATCH secrets vars', 'PATCH', '/projects/gibran-ai/secrets/mm-relay-secrets', {'variables': data}),
  ('PATCH secrets values', 'PATCH', '/projects/gibran-ai/secrets/mm-relay-secrets', {'values': data}),
]:
    st, txt = req(m, path, body)
    print(label, '->', st, txt[:200].replace('\n',' '))
    if st in (200, 201, 204): break
