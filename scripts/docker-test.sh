#!/usr/bin/env bash
set -euo pipefail

id="open-recommender-$(openssl rand -hex 10)"
image="${1:-open-recommender:local}"
API_KEY=$(openssl rand -hex 32)
ADMIN_KEY=$(openssl rand -hex 32)
export API_KEY ADMIN_KEY
consumer=$(mktemp -d)
cleanup() {
  rm -rf -- "$consumer"
  docker rm -f "$id" >/dev/null 2>&1 || true
  docker volume rm "$id" >/dev/null 2>&1 || true
}
trap cleanup EXIT
# Run all checks in a fresh application using exactly the package to be shipped.
if [[ -n ${2:-} ]]; then
  cp "$2" "$consumer/sdk.tgz"
else
  pnpm --filter @open-recommender/sdk pack --out "$consumer/sdk.tgz"
fi
mkdir "$consumer/scripts" "$consumer/benchmarks"
cp scripts/smoke.ts "$consumer/scripts/"
cp benchmarks/pctm-fixture.json "$consumer/benchmarks/"
(
  cd "$consumer"
  printf '%s\n' '{"private":true,"type":"module"}' >package.json
  npm install --offline --ignore-scripts --no-fund --no-audit ./sdk.tgz
)
docker volume create "$id" >/dev/null

start() {
  docker run --pull never --detach --name "$id" -p 127.0.0.1::8787 -v "$id:/data" \
    -e API_KEY -e ADMIN_KEY -e DB_PATH="/data/$1" "$image" >/dev/null
  BASE_URL="http://$(docker port "$id" 8787/tcp)"
  export BASE_URL
  for _ in {1..50}; do
    if curl -s -o /dev/null "$BASE_URL/"; then
      return
    fi
    sleep 0.2
  done
  docker logs "$id"
  return 1
}
for scenario in retries pctm; do
  start "$scenario.sqlite"
  node "$consumer/scripts/smoke.ts" write "$scenario"
  docker exec "$id" node scripts/snapshot.ts backup "/data/$scenario-backup.sqlite"
  docker rm -f "$id" >/dev/null
  start "$scenario.sqlite"
  node "$consumer/scripts/smoke.ts" restart "$scenario"
  docker rm -f "$id" >/dev/null
  docker run --pull never --rm -v "$id:/data" -e DB_PATH="/data/$scenario-restored.sqlite" \
    "$image" node scripts/snapshot.ts restore "/data/$scenario-backup.sqlite"
  start "$scenario-restored.sqlite"
  node "$consumer/scripts/smoke.ts" restore "$scenario"
  docker rm -f "$id" >/dev/null
done

# Exercise the documented stdin commands without mounting the customer's source file.
past=$(node -p 'new Date(Date.now() - 5000).toISOString()')
cutoff=$(node -p 'new Date().toISOString()')
cat >"$consumer/history.jsonl" <<JSON
{"eventId":"1","userId":"guide","itemId":"A","occurredAt":"$past"}
{"eventId":"2","userId":"guide","itemId":"B","occurredAt":"$past"}
{"eventId":"3","userId":"viewer","itemId":"A","occurredAt":"$past"}
{"eventId":"4","userId":"viewer","itemId":"B","occurredAt":"$cutoff"}
JSON
docker run --pull never --rm -i --network none "$image" node scripts/compare.ts - "$cutoff" \
  <"$consumer/history.jsonl" >"$consumer/report.json"
node -e 'require("node:assert/strict").partialDeepStrictEqual(require(process.argv[1]), {
  training: {events: 3}, evaluation: {eligible: 1}, pctm: {hits: 1, personalized: 1}
})' "$consumer/report.json"

docker run --pull never --rm -i --network none "$image" node scripts/compare.ts - \
  2026-12-08T00:00:00Z --validate-from 2026-12-07T00:00:00Z >"$consumer/validation.json" <<'JSON'
{"eventId":"p0","userId":"u7","itemId":"film-D","occurredAt":"2026-12-06T07:00:00Z"}
{"eventId":"p1","userId":"u9","itemId":"film-A","occurredAt":"2026-12-06T10:00:00Z"}
{"eventId":"p2","userId":"u9","itemId":"film-C","occurredAt":"2026-12-06T10:15:00Z"}
{"eventId":"p3","userId":"u7","itemId":"film-A","occurredAt":"2026-12-07T10:00:00Z"}
{"eventId":"p4","userId":"u7","itemId":"film-C","occurredAt":"2026-12-08T10:00:00Z"}
JSON
node -e 'require("node:assert/strict").partialDeepStrictEqual(require(process.argv[1]), {
  validation: {eligible: 1, selected: "week", test: {hits: 1, passes: null}}
})' "$consumer/validation.json"

start import.sqlite
docker exec -i -e TRAIN=1 "$id" node scripts/import.ts - <"$consumer/history.jsonl" |
  grep -Fx 'Training completed.'
docker exec -i "$id" node scripts/import.ts - <"$consumer/history.jsonl" |
  grep -Fx '0 new events, 4 duplicates.'
