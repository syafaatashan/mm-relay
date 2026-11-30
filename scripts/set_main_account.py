# scripts/set_main_account.py - Ganti akun utama relay di Northflank.
#
# Sumber akun utama (urut prioritas di relay):
#   1) MM_MAIN_EMAIL + MM_MAIN_PASSWORD   -> akun dari luar file kredensial
#   2) MM_MAIN_EMAIL (password dari file kredensial)
#   3) MM_MAIN_CRED_LINE=N                 -> baris ke-N file kredensial (DI LUAR pool)
#   4) baris pertama file kredensial       -> default
#
# Contoh:
#   python scripts/set_main_account.py --line 241
#   python scripts/set_main_account.py --email a@b.com --password 'secret'
import argparse, json, os, pathlib, urllib.request, urllib.error

ap = argparse.ArgumentParser()
ap.add_argument('--line', type=int, default=0)
ap.add_argument('--email', default='')
ap.add_argument('--password', default='')
ap.add_argument('--exclude', default='', help='email tambahan yang dikeluarkan dari pool payer (pisahkan koma)')
ap.add_argument('--apply', action='store_true')
args = ap.parse_args()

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

st, txt = req('GET', '/projects/gibran-ai/services/mm-relay')
d = (json.loads(txt).get('data') or {})
env = dict(d.get('runtimeEnvironment') or {})
print('env sebelum:', json.dumps({k: ('<secret>' if 'PASS' in k or 'TOKEN' in k or 'KEY' in k else v) for k, v in sorted(env.items())})[:400])

env.pop('MM_MAIN_EMAIL', None)
env.pop('MM_MAIN_PASSWORD', None)
env.pop('MM_MAIN_CRED_LINE', None)
if args.exclude:
    env['MM_EXCLUDE_EMAILS'] = args.exclude
if args.line:
    env['MM_MAIN_CRED_LINE'] = str(args.line)
if args.email:
    env['MM_MAIN_EMAIL'] = args.email
    if args.password: env['MM_MAIN_PASSWORD'] = args.password

if not args.apply:
    print('DRY-RUN. Tambahkan --apply untuk menulis ke Northflank.')
    print('env sesudah:', json.dumps({k: ('<secret>' if 'PASS' in k or 'TOKEN' in k or 'KEY' in k else v) for k, v in sorted(env.items())})[:400])
    raise SystemExit(0)

st, txt = req('PATCH', '/projects/gibran-ai/services/combined/mm-relay', {'runtimeEnvironment': env})
print('PATCH runtimeEnvironment ->', st, txt[:200].replace('\n', ' '))
print('Deploy ulang: python scripts/nf_build_relay.py')
