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
  docker volume rm "$id" >/dev/null
}
trap cleanup EXIT
docker volume create "$id" >/dev/null

start() {
  docker run --detach --name "$id" -p 127.0.0.1::8787 -v "$id:/data" \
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
node scripts/smoke.ts write
docker exec "$id" node scripts/snapshot.ts backup /data/snapshot.sqlite
docker rm -f "$id" >/dev/null
start recommender.sqlite
node scripts/smoke.ts verify
docker rm -f "$id" >/dev/null
docker run --rm -v "$id:/data" -e DB_PATH=/data/restored.sqlite \
  "$image" node scripts/snapshot.ts restore /data/snapshot.sqlite
start restored.sqlite
node scripts/smoke.ts verify

# Test the published file layout with no workspace links or registry requests.
pnpm --filter @open-recommender/sdk pack --out "$consumer/sdk.tgz"
cd "$consumer"
printf '%s\n' '{"private":true,"type":"module"}' >package.json
npm install --offline --ignore-scripts --no-fund --no-audit ./sdk.tgz
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { OpenRecommender } from '@open-recommender/sdk'
const client = new OpenRecommender({ apiKey: process.env.API_KEY, baseUrl: process.env.BASE_URL })
await client.track('fresh-viewer', 'a')
assert.deepEqual(await client.recommend('fresh-viewer'), ['b'])
JS
