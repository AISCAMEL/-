#!/usr/bin/env bash
# uptime-check.sh を手元の偽サーバーで確かめる（外部への通信なし）
set -uo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-38131}"; S="$(mktemp -d)"
python3 -I - "$PORT" "$S" <<'PY' &
import os, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
port, d = int(sys.argv[1]), sys.argv[2]
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        k = "health" if self.path == "/health" else "ready"
        codes = open(os.path.join(d, k)).read().split(); c = int(codes[0])
        if len(codes) > 1: open(os.path.join(d, k), "w").write(" ".join(codes[1:]))
        b = b'{"ok":true,"failed":["DB"]}'
        self.send_response(c); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
PY
PID=$!; trap 'kill $PID 2>/dev/null; rm -rf "$S"' EXIT; sleep 1
bad=0
t() { echo "$2" > "$S/health"; echo "$3" > "$S/ready"; : > "$S/out"
  GITHUB_OUTPUT="$S/out" TARGET="${5:-http://127.0.0.1:$PORT/}" TRIES=3 WAIT_SEC=0 LIMIT_WAIT_SEC=0 bash ./uptime-check.sh >/dev/null
  got=$(sed -n 's/^state=//p' "$S/out"); if [ "$got" = "$4" ]; then echo "PASS $1"; else echo "FAIL $1: $got（期待 $4）"; bad=1; fi; }
t "正常"                         "200"         "200" up
t "429のあと応答"                "429 429 200" "404" up
t "429だけ → 届かなかった"       "429"         "200" limited
t "502 → 異常"                   "502"         "200" down
t "429と502 → 異常"              "429 502 429" "200" down
t "/ready で不足 → 異常"         "200"         "503" down
t "つながらない → 異常"          "200"         "200" down "http://127.0.0.1:9"
exit $bad
