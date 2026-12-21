#!/usr/bin/env bash
set -euo pipefail

image=${1:-open-recommender:local}
network="reco-test-$(openssl rand -hex 8)"
API_KEY=$(openssl rand -hex 32)
ADMIN_KEY=$(openssl rand -hex 32)
POSTGRES_PASSWORD=$(openssl rand -hex 32)
export API_KEY ADMIN_KEY POSTGRES_PASSWORD
tmp=$(mktemp -d)
containers=()
cleanup() {
  rm -rf -- "$tmp"
  for id in "${containers[@]}"; do docker rm -fv "$id" >/dev/null || true; done
  docker network rm "$network" >/dev/null
}
docker network create "$network" >/dev/null
trap cleanup EXIT
run() {
  id=$(docker run --detach --network "$network" "$@")
  containers+=("$id")
}
app() {
  run --pull never -e API_KEY -e ADMIN_KEY -p 127.0.0.1::8787 "$@" "$image"
  url="http://$(docker port "$id" 8787/tcp)"
  expect "$url/readyz" 204
}
code() {
  curl --max-time 15 -so /dev/null -w '%{http_code}' "$@"
}
expect() {
  for _ in {1..40}; do
    if [[ $(code "$1") == "$2" ]]; then return; fi
    sleep 0.25
  done
  echo "Expected $1 to return $2" >&2
  return 1
}
event() {
  code -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' -d "$body" "$1/v1/events"
}
status() {
  code -H "Authorization: Bearer $ADMIN_KEY" "$1/admin/status"
}
body='{"eventId":"first","userId":"alice","itemId":"book","occurredAt":"'$(date -u +%FT%TZ)'"}'

# Fill only a disposable, size-limited filesystem.
app --tmpfs /data:size=8m,uid=1000,gid=1000
output=$(docker exec "$id" dd if=/dev/zero of=/data/pad bs=4096 count=2048 2>&1 || true)
[[ $output == *'No space left'* ]]
[[ $(event "$url") == 503 ]]
expect "$url/readyz" 503
expect "$url/livez" 204
docker exec "$id" rm /data/pad
expect "$url/readyz" 204
[[ $(event "$url") == 201 ]]
echo 'SQLite full volume and retry passed'

run --network-alias database -e POSTGRES_PASSWORD postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328 -c max_connections=12
db=$id
for _ in {1..60}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 0.5
done
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@database:5432/postgres?sslmode=disable"
app -e DATABASE_URL
first=$id
a=$url
app -e DATABASE_URL
b=$url
[[ $(event "$a") == 201 ]]
docker kill "$first" >/dev/null
[[ $(event "$b") == 200 ]]
docker start "$first" >/dev/null
a="http://$(docker port "$first" 8787/tcp)"
expect "$a/readyz" 204
[[ $(event "$a") == 200 ]]
echo 'PostgreSQL failover and replay passed'

# Occupy the four pool slots with pending queries or new connections and exceed the ten-second pool checkout timeout.
docker pause "$db" >/dev/null
workers=()
for index in {1..12}; do
  status "$b" >"$tmp/$index" &
  workers+=("$!")
done
expect "$b/readyz" 503
expect "$b/livez" 204
sleep 11
docker unpause "$db" >/dev/null
failures=0
for worker in "${workers[@]}"; do
  wait "$worker"
done
for file in "$tmp"/*; do
  case $(cat "$file") in
  503) failures=$((failures + 1)) ;;
  200) ;;
  *) exit 1 ;;
  esac
done
echo "rejected=$failures"
((failures >= 8 && failures < 12))
expect "$b/readyz" 204
echo 'PostgreSQL pool saturation and recovery passed'

docker network disconnect "$network" "$db"
expect "$a/readyz" 503
expect "$b/readyz" 503
expect "$a/livez" 204
docker network connect --alias database "$network" "$db"
expect "$a/readyz" 204
expect "$b/readyz" 204
[[ $(event "$b") == 200 ]]
echo 'PostgreSQL network loss and recovery passed'

# Exhaust server slots independently from the client pool.
sql() {
  docker exec "$db" psql -XAtq -U postgres -v ON_ERROR_STOP=1 -c "$1"
}
sql "select pg_terminate_backend(pid) from pg_stat_activity where backend_type='client backend' and pid<>pg_backend_pid()" >/dev/null
for _ in {1..12}; do
  docker exec -d "$db" psql -U postgres -c 'select pg_sleep(20)'
done
sleep 1
if sql 'select 1' 2>"$tmp/error"; then exit 1; fi
grep -q 'too many clients' "$tmp/error"
expect "$a/readyz" 503
expect "$b/readyz" 503
[[ $(status "$a") == 503 ]]
docker restart -t 1 "$db" >/dev/null
expect "$a/readyz" 204
expect "$b/readyz" 204
[[ $(event "$a") == 200 ]]
echo 'PostgreSQL server connection exhaustion and restart passed'
