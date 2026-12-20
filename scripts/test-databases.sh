#!/usr/bin/env bash
set -euo pipefail

container=
backup=$(mktemp)
server=
cleanup() {
  rm -f -- "$backup"
  if [[ -n $server ]]; then
    docker rm -fv "$server" >/dev/null 2>&1 || true
  fi
  if [[ -n $container ]]; then
    docker rm -fv "$container" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Replace the whole application container. Only the network database survives.
check_server() {
  local action=$1 attempt
  server=$(docker run --pull never --detach --network "container:$container" \
    -e DATABASE_URL -e API_KEY -e ADMIN_KEY "${DATABASE_TEST_IMAGE:-open-recommender:local}")
  for attempt in {1..90}; do
    if curl -fs --max-time 3 -o /dev/null "$BASE_URL/readyz"; then
      node scripts/smoke.ts "$action" retries
      docker rm -fv "$server" >/dev/null
      server=
      return
    fi
    sleep 0.25
  done
  docker logs "$server"
  return 1
}

start_database() {
  local attempt
  container=$(env -u DOCKER_DEFAULT_PLATFORM docker run --pull missing --detach -p "127.0.0.1::$port" -p 127.0.0.1::8787 "${env_args[@]}" "$image")
  endpoint=$(docker port "$container" "$port/tcp")
  BASE_URL="http://$(docker port "$container" 8787/tcp)"
  for attempt in {1..90}; do
    if [[ $scheme == postgresql ]]; then
      if docker exec "$container" pg_isready -h 127.0.0.1 -U recommender -d recommender >/dev/null 2>&1; then
        break
      fi
    elif MYSQL_PWD=$TEST_DB_PASSWORD docker exec -e MYSQL_PWD "$container" \
      "$client" --protocol=TCP -h 127.0.0.1 -u recommender recommender -e 'SELECT 1' >/dev/null 2>&1; then
      break
    fi
    if [[ $attempt == 90 ]]; then
      printf '%s did not become ready\n' "${image%@*}" >&2
      return 1
    fi
    sleep 1
  done
}

# Capture the whole database while the app is stopped. Never reuse its volume.
dump_database() {
  if [[ $scheme == postgresql ]]; then
    docker exec "$container" pg_dump -U recommender -Fc recommender
  else
    local -a dump=(mysqldump --set-gtid-purged=OFF)
    if [[ $scheme == mariadb ]]; then
      dump=(mariadb-dump)
    fi
    MYSQL_PWD=$TEST_DB_PASSWORD docker exec -e MYSQL_PWD "$container" "${dump[@]}" \
      -u recommender --single-transaction --no-tablespaces --hex-blob \
      --skip-add-drop-table --skip-add-locks recommender
  fi
}

restore_database() {
  if [[ $scheme == postgresql ]]; then
    docker exec -i "$container" pg_restore --single-transaction -U recommender -d recommender
  else
    MYSQL_PWD=$TEST_DB_PASSWORD docker exec -i -e MYSQL_PWD "$container" \
      "$client" -u recommender recommender
  fi
}

run_database() {
  local image scheme port client endpoint BASE_URL API_KEY ADMIN_KEY DATABASE_URL
  local -a env_args
  local TEST_DB_PASSWORD TEST_DB_ROOT_PASSWORD POSTGRES_PASSWORD MYSQL_PASSWORD MYSQL_ROOT_PASSWORD
  TEST_DB_PASSWORD=$(openssl rand -hex 24)
  TEST_DB_ROOT_PASSWORD=$(openssl rand -hex 24)
  export TEST_DB_PASSWORD TEST_DB_ROOT_PASSWORD

  case $1 in
  postgres)
    image=postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328
    scheme=postgresql
    port=5432
    env_args=(-e POSTGRES_USER=recommender -e POSTGRES_DB=recommender)
    export POSTGRES_PASSWORD=$TEST_DB_PASSWORD
    env_args+=(-e POSTGRES_PASSWORD)
    ;;
  mysql | mariadb)
    image=mysql:8.4@sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378
    client=mysql
    scheme=mysql
    if [[ $1 == mariadb ]]; then
      image=mariadb:11.8@sha256:f9c8e1499321d4fef75cd16828bfa6e64a108710ab50c27a27e27812f22afc24
      client=mariadb
      scheme=mariadb
    fi
    port=3306
    export MYSQL_PASSWORD=$TEST_DB_PASSWORD MYSQL_ROOT_PASSWORD=$TEST_DB_ROOT_PASSWORD
    env_args=(-e MYSQL_USER=recommender -e MYSQL_DATABASE=recommender -e MYSQL_PASSWORD -e MYSQL_ROOT_PASSWORD)
    ;;
  *)
    printf 'Unknown database: %s\n' "$1" >&2
    return 2
    ;;
  esac

  printf 'Testing %s\n' "${image%@*}"
  start_database
  # Retried requests must observe committed receipts after waiting for a lock,
  # even on a host with a transaction-wide snapshot by default.
  if [[ $scheme == postgresql ]]; then
    docker exec "$container" psql -v ON_ERROR_STOP=1 -U recommender -d recommender \
      -c "ALTER DATABASE recommender SET default_transaction_isolation = 'repeatable read'"
  fi
  TEST_DATABASE_URL="$scheme://recommender:$TEST_DB_PASSWORD@$endpoint/recommender" \
    node --test scripts/test-databases.ts
  DATABASE_URL="$scheme://recommender:$TEST_DB_PASSWORD@127.0.0.1:$port/recommender"
  API_KEY=$(openssl rand -hex 32)
  ADMIN_KEY=$(openssl rand -hex 32)
  export DATABASE_URL BASE_URL API_KEY ADMIN_KEY
  check_server write
  dump_database >"$backup"
  check_server restart
  docker rm -fv "$container" >/dev/null
  container=

  start_database
  restore_database <"$backup"
  check_server restore
  docker rm -fv "$container" >/dev/null
  container=

  start_database
  TEST_DATABASE_URL="$scheme://recommender:$TEST_DB_PASSWORD@$endpoint/recommender" \
    TEST_DB_CONTAINER="$container" node --test scripts/test-migration.ts
  docker rm -fv "$container" >/dev/null
  container=
}

if (($# == 0)); then
  set -- postgres mysql mariadb
fi
for database in "$@"; do
  run_database "$database"
done
