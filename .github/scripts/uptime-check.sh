#!/usr/bin/env bash
# バックエンドの /health と /ready を確かめ、結果を state=up|down|limited で返す（.github/workflows/keepalive.yml から使う）。
#   up      … 応答あり
#   down    … 応答なし・エラー・/ready で不足あり（本当の異常）
#   limited … Render の入口が 429（回数制限）を返し続け、アプリまで届かなかった。呼び出し元ごとの制限で、アプリの故障とは限らない
# 必要な env: TARGET ／ 任意: TRIES(6) WAIT_SEC(15) LIMIT_WAIT_SEC(30) TRY_TIMEOUT_SEC(90)
set -uo pipefail
TARGET="${TARGET%/}"; TRIES="${TRIES:-6}"; WAIT_SEC="${WAIT_SEC:-15}"; LIMIT_WAIT_SEC="${LIMIT_WAIT_SEC:-30}"; TRY_TIMEOUT_SEC="${TRY_TIMEOUT_SEC:-90}"
OUT="${GITHUB_OUTPUT:-/dev/stdout}"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
finish() { { echo "state=$1"; echo "health=$2"; echo "ready=${3:-}"; echo "failed=${4:-}"; } >> "$OUT"; echo "結果: $1"; exit 0; }

code=000; saw429=0; sawerr=0
for i in $(seq 1 "$TRIES"); do
  code=$(curl -s -D "$tmp/h" -o "$tmp/health.json" -w '%{http_code}' --max-time "$TRY_TIMEOUT_SEC" "$TARGET/health") || code=000
  why=$(tr -d '\r' < "$tmp/h" 2>/dev/null | awk 'tolower($1)=="x-render-routing:"{print $2; exit}')
  echo "attempt $i: /health -> $code ${why:+($why)}"
  [ "$code" = "200" ] && break
  case "$code" in 429) saw429=1; w=$((LIMIT_WAIT_SEC * i)) ;; 000) w="$WAIT_SEC" ;; *) sawerr=1; w="$WAIT_SEC" ;; esac
  [ "$i" -lt "$TRIES" ] && sleep "$w"
done
if [ "$code" != "200" ]; then
  # 5xx などが1度でもあれば異常。429（と、起動待ちの時間切れ）だけなら「届かなかった」
  if [ "$saw429" = 1 ] && [ "$sawerr" = 0 ]; then finish limited "$code"; else finish down "$code"; fi
fi
jq -c '{ok, db, llm_provider, build}' "$tmp/health.json" 2>/dev/null || true

# DB へ軽い問い合わせが1回走る（無通信での自動停止を防ぐ）。課金 API は呼ばない
ready=$(curl -s -o "$tmp/ready.json" -w '%{http_code}' --max-time 30 "$TARGET/ready") || ready=000
echo "/ready -> $ready"
case "$ready" in
  200) finish up 200 200 ;;
  404) echo "/ready が未デプロイのため /health のみで判定します。"; finish up 200 skip ;;
  429) echo "/ready は回数制限のため、/health のみで判定します。"; finish up 200 skip ;;
  *) finish down 200 "$ready" "$(jq -r '(.failed // []) | join(", ")' "$tmp/ready.json" 2>/dev/null | tr -d '\n' | cut -c1-300)" ;;
esac
