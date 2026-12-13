---
title: Quickstart
description: Run OpenRecommender locally and check that a new watch changes the very next recommendation.
---

Run a local server, record a watch and get two unseen video IDs. Then train a model and see the order change for the same viewer.

## Build with Docker

Use Git, Docker and curl in one Bash or Zsh terminal. Start with port 8787 free and a fresh Docker volume named `recommender`. If you already have the repository, open its root directory and skip the clone.

```sh
git clone https://github.com/open-recommender/open-recommender.git
cd open-recommender
```

Docker downloads dependencies and builds the server and WebAssembly engine on amd64 or arm64. You can leave Node.js, pnpm and Rust inside Docker.

```sh
docker build -t open-recommender:local .
```

## Start your server

Use `API_KEY` in your backend for watches and recommendations. Reserve `ADMIN_KEY` for trusted tools that can train models or delete data. Keep both keys out of client code and version control.

```sh
generate_recommender_key() {
  docker run --rm open-recommender:local node -p 'require("node:crypto").randomBytes(32).toString("hex")'
}
export API_KEY=$(generate_recommender_key)
export ADMIN_KEY=$(generate_recommender_key)
docker run --rm -d --name open-recommender \
  -p 127.0.0.1:8787:8787 -v recommender:/data \
  -e API_KEY -e ADMIN_KEY open-recommender:local

curl -fsS -w '\n' --retry 5 --retry-all-errors --retry-delay 1 \
  -H "Authorization: Bearer $ADMIN_KEY" http://127.0.0.1:8787/admin/status
```

On a fresh database, look for `"personalized":false` and `"modelVersion":null`. This example binds to localhost. Use HTTPS for remote connections.

## Seed a starter list

This replaces the starter list. New viewers can get recommendations before anyone has watched a video.

```sh
curl -fsS -w '\n' -X PUT http://127.0.0.1:8787/admin/seed \
  -H "Authorization: Bearer $ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"items":["film-A","film-B","film-C"]}'
```

## Record a watch and ask for recommendations

```sh
WATCHED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -fsS -w '\n' http://127.0.0.1:8787/v1/events \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" --data @- <<JSON
{"eventId":"play-1","userId":"u7","itemId":"film-A","watchedAt":"$WATCHED_AT"}
JSON

curl -fsS -w '\n' http://127.0.0.1:8787/v1/recommendations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"u7","limit":2}'
```

The first write returns `"duplicate":false`. Expect `"items":["film-B","film-C"]` and `"strategy":"seed"` on the next request. The watch immediately removes `film-A` for `u7`.

To retry a watch, reuse the original event ID and timestamp. Changing the timestamp for `play-1` returns HTTP 409. Give each new watch a new event ID.

## Optional TypeScript SDK

To make the same calls from a server-side app, install Node.js 26.15 and pnpm 12.29 on your host. Keep the Docker server running. This example uses a second viewer.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:sdk
node --input-type=module <<'JS'
import { OpenRecommender } from './sdk/dist/index.js'

const reco = new OpenRecommender({
  apiKey: process.env.API_KEY,
  baseUrl: 'http://127.0.0.1:8787',
})

await reco.track('u8', 'film-A')
console.log(await reco.recommend('u8', { limit: 2 }))
JS
```

Expect `['film-B', 'film-C']`. Inside a workspace linked to the local SDK package, import `OpenRecommender` from `@open-recommender/sdk`. Keep it on the server.

## Verify personalization

Record another viewer watching `film-A` then `film-C`. Train once and repeat the original request for `u7`. The example uses the same timestamp for both watches, so the event IDs break the tie.

```sh
for item in film-A film-C; do
  curl -fsS -w '\n' http://127.0.0.1:8787/v1/events \
    -H "Authorization: Bearer $API_KEY" \
    -H "Content-Type: application/json" --data @- <<JSON
{"eventId":"demo-$item","userId":"u9","itemId":"$item","watchedAt":"$WATCHED_AT"}
JSON
done

curl -fsS -w '\n' -X POST http://127.0.0.1:8787/admin/train \
  -H "Authorization: Bearer $ADMIN_KEY"

curl -fsS -w '\n' http://127.0.0.1:8787/v1/recommendations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"u7","limit":2}'
```

Expect `"items":["film-C","film-B"]`, `"strategy":"personalized"` and `"modelVersion":"v1"`. The model learned that `film-C` followed `film-A`. The starter list fills the second slot. To turn off personalization and keep the watches, use [`DELETE /admin/model`](./api/#admin-operations).

## Optional comparison on your own data

The offline comparison uses Node.js 26.15 and a local engine build. Follow the [development setup](https://github.com/open-recommender/open-recommender#develop-locally) through `pnpm build:engine` first.

Use a local JSONL file with one [watch event](./api/#record-a-watch) per line. Keep the file outside version control. Pick an RFC 3339 cutoff inside the history so both sides contain watches. For example, if your file spans December 1–12, 2026, run this command from the repository root.

```sh
pnpm compare history.jsonl 2026-12-08T00:00:00Z
```

Compare prediction quality on later watches with popularity. If the sample is small or performance varies across cutoffs, keep popularity as the default. The [public benchmark](https://github.com/open-recommender/open-recommender/blob/main/benchmarks/README.md) includes a case where popularity performed better.

## Import recent watches

Keep real data separate from the example watches. For a fresh database, stop the example and start the server with `-v recommender-live:/data`. The importer uses `http://127.0.0.1:8787` unless you set `BASE_URL`.

With Node.js 26.15 and pnpm 12.29 installed, run `pnpm run import history.jsonl` with `API_KEY` set. To train after a successful import, set the matching `ADMIN_KEY` and run `TRAIN=1 pnpm run import history.jsonl` instead.

Each file can contain up to 100,000 distinct event IDs. The CLI checks the entire file before contacting the server and sends a snapshot of the validated rows. All watches must fall within the 28-day window. Repeated IDs with the same watch count as duplicates. Conflicting IDs stop the import.

Each successful write counts toward your limits and remains saved if a later request fails. To resume, append the reported one-based line and SHA-256 to the original command, for example `pnpm run import history.jsonl 42 <sha256>`. Replace `<sha256>` with the printed digest. Keep the original file byte-for-byte unchanged. Passing only the line number still works but skips the checksum comparison.

## If you get an empty list

`"strategy":"empty"` means no eligible candidates remain. The server excludes blocked videos and anything the viewer watched in the last 28 days. [Seed a starter list](#seed-a-starter-list) with at least one unseen, active video and repeat the recommendation request. A list shorter than `limit` is valid.

## Stop and restart

```sh
docker stop open-recommender
```

Docker removes the container and keeps SQLite data in the named volume. Repeat the `docker run --rm -d` command under [Start your server](#start-your-server) with the same volume (`recommender` for the example). If you generate new keys, update your backend and admin tools. You can request recommendations again without replaying the watches.
