#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Deploy mm-relay ke Northflank (project gibran-ai) sebagai service baru.

Sekali jalan: buat service mm-relay dari Dockerfile di repo mm-relay-src,
lalu pasang secret (passphrase vault + relay key).
"""
import json, os, sys, time, urllib.error, urllib.request

CFG = os.path.join(os.environ["USERPROFILE"], ".northflank", "config.json")
API = "https://api.northflank.com/v1"
PROJECT = "/projects/gibran-ai"
SERVICE = PROJECT + "/services/mm-relay"

cfg = json.load(open(CFG, encoding="utf-8"))
ctx = next((c for c in cfg["contexts"] if c["name"] == cfg["current"]), cfg["contexts"][0])
TOKEN = ctx["token"]


def req(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {"Authorization": "Bearer " + TOKEN, "Accept": "application/json"}
    if data is not None:
        h["Content-Type"] = "application/json"
    r = urllib.request.Request(API + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=90) as resp:
            return resp.status, resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except Exception as e:
        return -1, str(e)


def main():
    repo = sys.argv[1] if len(sys.argv) > 1 else "syafaatashan/mm-relay-src"
    branch = sys.argv[2] if len(sys.argv) > 2 else "master"
    st, txt = req("POST", PROJECT + "/services", {
        "name": "mm-relay",
        "type": "service",
        "repository": {"type": "github", "owner": repo.split("/")[0], "repo": repo.split("/")[-1], "branch": branch},
        "build": {"type": "docker", "dockerfile": {"path": "Dockerfile", "context": "."}},
        "runtime": {"type": "node", "nodeVersion": "24"},
        "ports": [{"name": "http", "port": 8787, "protocol": "http", "exposePublic": True}],
        "envVars": [
            {"key": "PORT", "value": "8787"},
            {"key": "MM_VAULT_FILE", "value": "/data/vault.enc"},
            {"key": "MM_REFRESH_LOCK", "value": "/data/refresh.lock"},
            {"key": "MINIMAX_TIMEZONE", "value": "Asia/Makassar"},
        ],
    })
    print("POST /services ->", st, txt[:300])
    if st not in (200, 201):
        print("GAGAL buat service. Maybe sudah ada; cek manual.")
        return 1
    time.sleep(3)
    st2, txt2 = req("GET", SERVICE)
    print("GET service ->", st2, txt2[:200])
    return 0


if __name__ == "__main__":
    sys.exit(main())
