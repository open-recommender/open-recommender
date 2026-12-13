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
cp scripts/smoke.ts "$consumer/"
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
start recommender.sqlite
node "$consumer/smoke.ts" write
docker exec "$id" node scripts/snapshot.ts backup /data/snapshot.sqlite
docker rm -f "$id" >/dev/null
start recommender.sqlite
node "$consumer/smoke.ts" verify
docker rm -f "$id" >/dev/null
docker run --pull never --rm -v "$id:/data" -e DB_PATH=/data/restored.sqlite \
  "$image" node scripts/snapshot.ts restore /data/snapshot.sqlite
start restored.sqlite
node "$consumer/smoke.ts" verify
