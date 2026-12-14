#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
seconds=${SOAK_SECONDS:-1800}
[[ $seconds =~ ^[1-9][0-9]{0,4}$ ]] || exit 2
stage=$(mktemp -d)
pid=
cleanup() {
  if [[ -n $pid ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
unset DATABASE_URL
export API_KEY=loopback-benchmark DB_PATH="$stage/test.sqlite" HOST=127.0.0.1
ADMIN_KEY=$(openssl rand -hex 32)
export ADMIN_KEY
export BENCH_CONCURRENCY=10 BENCH_REQUESTS=10000 BENCH_CONNECTIONS=reuse
node benchmarks/http.ts seed "$DB_PATH"
export PORT=0
node server.ts >"$stage/log" &
pid=$!
for _ in {1..100}; do
  if grep -Fq "listening on $HOST:" "$stage/log"; then break; fi
  kill -0 "$pid"
  sleep 0.1
done
PORT=$(awk -F: '/^OpenRecommender listening on / {print $NF}' "$stage/log")
[[ $PORT =~ ^[1-9][0-9]{0,4}$ ]]
admin() {
  curl -fsS --max-time 120 -H "Authorization: Bearer $ADMIN_KEY" -X "$1" "http://$HOST:$PORT/admin/$2"
}
start=$SECONDS
round=0
digest=
while ((SECONDS - start < seconds)); do
  round=$((round + 1))
  trainer=
  if ((round % 10 == 0)); then
    admin POST train >"$stage/train" &
    trainer=$!
  fi
  node benchmarks/http.ts client "$PORT" >"$stage/result"
  if [[ -n $trainer ]]; then wait "$trainer"; fi
  current=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).orderedResultsSha256' "$stage/result")
  digest=${digest:-$current}
  [[ $digest == "$current" && $digest != null ]]
  rss=$(ps -o rss= -p "$pid")
  admin GET status >"$stage/status"
  node --input-type=module - "$stage" "$round" "$((SECONDS - start))" "$rss" <<'JS'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const [, , dir, n, seconds, rss] = process.argv
const read = name => JSON.parse(readFileSync(dir + '/' + name, 'utf8'))
const result = read('result')
const {usage,modelVersion} = read('status')
assert.equal(result.samples, 10000)
assert.equal(result.reused, result.samples)
assert.deepEqual(result.errors, {})
assert.equal(usage.recommendations, Number(n) * 10010)
assert.equal(modelVersion, 'v' + (1 + Math.floor(Number(n) / 10)))
console.log(JSON.stringify({round:Number(n),seconds:Number(seconds),rssKiB:Number(rss),modelVersion,...result}))
JS
done
kill -TERM "$pid"
wait "$pid"
pid=
