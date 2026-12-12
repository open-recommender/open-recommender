---
title: Quickstart
description: Run OpenRecommender locally and check that a new watch changes the very next recommendation.
---

Start with a fresh local database. You’ll seed three videos, record a watch and get two unseen IDs back.

## Build with Docker

Run these commands from the root of an [OpenRecommender checkout](https://github.com/open-recommender/open-recommender). Docker builds the server and its WebAssembly engine on amd64 or arm64. The first build downloads dependencies. You can leave Node.js, pnpm and Rust inside Docker.

```sh
docker build -t open-recommender:local .
```

## Start your server

Keep these keys in your server environment. The admin key allows destructive actions. Store it separately from the key you use in your app.

```sh
generate_recommender_key() {
  docker run --rm open-recommender:local node -p 'require("node:crypto").randomBytes(32).toString("hex")'
}
export API_KEY=$(generate_recommender_key)
export ADMIN_KEY=$(generate_recommender_key)
docker run --rm -d --name open-recommender \
  -p 127.0.0.1:8787:8787 -v recommender:/data \
  -e API_KEY -e ADMIN_KEY open-recommender:local
```

The named volume keeps the database when the container stops. This example binds to localhost. Use HTTPS for remote connections.

## Seed a starter list

Use curl in the same terminal. These IDs give a new viewer something to watch while the project gathers history.

```sh
curl -fsS -X PUT http://127.0.0.1:8787/admin/seed \
  -H "Authorization: Bearer $ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"items":["film-A","film-B","film-C"]}'
```

## Record a watch and ask for recommendations

```sh
curl -fsS http://127.0.0.1:8787/v1/events \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" --data @- <<JSON
{"eventId":"play-1","userId":"u7","itemId":"film-A","watchedAt":"$(date -u +%Y-%m-%dT%H:%M:%SZ)"}
JSON

curl -fsS http://127.0.0.1:8787/v1/recommendations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"userId":"u7","limit":2}'
```

Expect `"items":["film-B","film-C"]` and `"strategy":"seed"`. The watch immediately removes `film-A`. New projects use starter lists and popularity. Once you have ordered watches, you can [enable personalization](/docs/api/#admin-operations).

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

## Optional comparison on your own data

The offline comparison uses Node.js 26.15 and a local engine build. Follow the [development setup](https://github.com/open-recommender/open-recommender#develop-locally) through `pnpm build:engine` first.

Use a local JSONL file with one [watch event](/docs/api/#record-a-watch) per line. Keep the file outside version control. Pick an RFC 3339 cutoff inside the history so both sides contain watches. For example, if your file spans December 1–12, 2026, run this command from the repository root.

```sh
pnpm compare history.jsonl 2026-12-08T00:00:00Z
```

Compare prediction quality on later watches with popularity. If the sample is small or performance varies across cutoffs, keep popularity as the default. The [public benchmark](/benchmarks/) includes a case where popularity performed better.

## Import recent watches

Run `pnpm run import history.jsonl` with `API_KEY` set. The importer uses `http://127.0.0.1:8787` unless you set `BASE_URL`. Each file can contain up to 100,000 distinct event IDs. The CLI checks the entire file before contacting the server and sends a snapshot of the validated rows. All watches must fall within the 28-day window. Repeated IDs with the same watch count as duplicates. Conflicting IDs stop the import.

Each successful write counts toward your limits and remains saved if a later request fails. To resume, append the reported one-based line and SHA-256 to the original command, for example `pnpm run import history.jsonl 42 <sha256>`. Replace `<sha256>` with the printed digest. Keep the original file byte-for-byte unchanged. Passing only the line number still works but skips the checksum comparison.

To opt in after importing, explicitly train the project with your admin key.

```sh
curl -fsS -X POST http://127.0.0.1:8787/admin/train \
  -H "Authorization: Bearer $ADMIN_KEY"
```

Use `DELETE /admin/model` to return to popularity and the starter list while retaining watch history.

## If you get an empty list

Check that the project has unseen, active videos. Supply a starter list or collect watches from multiple viewers and [build a model](/docs/api/#admin-operations). If all candidates have been watched or blocked, the engine can return fewer IDs than requested.

Run `docker stop open-recommender` to stop the example. You can also [try the browser demo](/demo/) without installing anything.
