# OpenRecommender

OpenRecommender ranks **what someone might choose next**. Give the PCTM engine a sequence of item IDs per person. Purchases predict the next product, article reads predict the next article, and plays predict the next video. [Explore use cases and limits](https://open-recommender.github.io/open-recommender/#where-can-i-use-it).

The embedded engine accepts ordered IDs directly. The self-hosted HTTP server records item interactions such as purchases, reads and plays. Your app looks up display details for the returned IDs.

**[Try it in your browser](https://open-recommender.github.io/open-recommender/)** · [Train a model](https://open-recommender.github.io/open-recommender/training/) · [Copy the AI coding prompt](https://open-recommender.github.io/open-recommender/#start-with-an-ai-coding-assistant) · [한국어로 시작하기](https://open-recommender.github.io/open-recommender/ko/)

Select **City garden** in the demo. The watched video disappears and **Seedlings** moves up to first place. Reset to try a different history.

| What do you have?                       | Start here                                                                                                                                                                                                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An app that needs to store interactions | [Run the server locally](#run-with-docker), then call it from your backend using [TypeScript](https://open-recommender.github.io/open-recommender/sdk/), [Python](https://open-recommender.github.io/open-recommender/python/) or [HTTP](https://open-recommender.github.io/open-recommender/api/). |
| Your own ordered histories              | [Embed the engine](#embed-the-engine) in Node.js, Python, Rust, Go or Java. Your app owns storage and training.                                                                                                                                                                                     |
| A recommendation list to improve        | [Compare against popularity](https://open-recommender.github.io/open-recommender/data/). [Measured results](https://open-recommender.github.io/open-recommender/results/) vary by dataset.                                                                                                          |

**Preparing v1.0.0.** Build from source until the release is published. The server, TypeScript SDK, Node.js core, Rust engine and Python package share this version. [Compatibility and upgrades](https://open-recommender.github.io/open-recommender/project/#v100) · [Release checklist](RELEASING.md)

[Operations](https://open-recommender.github.io/open-recommender/operations/) · [Troubleshooting](https://open-recommender.github.io/open-recommender/troubleshooting/) · [OpenAPI](https://open-recommender.github.io/open-recommender/openapi.yaml) · [Benchmarks](https://open-recommender.github.io/open-recommender/results/) · [Contributing](CONTRIBUTING.md) · [Verification](engine/README.md)

## How often did the next choice appear in the top ten?

| Offline evaluation           | Predictions |  PCTM |              Popularity |
| ---------------------------- | ----------: | ----: | ----------------------: |
| KuaiRand-Pure · April        |      19,183 | 7.28% |          5.99% (7 days) |
| KuaiRand-Pure · May          |       7,947 | 7.52% |        6.32% (24 hours) |
| MovieLens 100K · next rating |         106 | 6.60% | 8.49% (training period) |

A separate chronological replay updated each history after every prediction. A daily PCTM model hit 1,274 of 14,415 targets versus 839 for hourly refreshed seven-day popularity. These are historical predictions. Measuring changes in engagement requires a live experiment. [Cohorts, exclusions, NDCG and reproducible results](https://open-recommender.github.io/open-recommender/results/)

## Try it in one command

With Git, Bash and Docker running, use a fresh directory. The first build downloads dependencies.

```sh
git clone --depth 1 https://github.com/open-recommender/open-recommender.git && cd open-recommender && bash scripts/quickstart.sh
```

Already in the checkout? Run `bash scripts/quickstart.sh`. The [demo](examples/quickstart.ts) starts an isolated HTTP server with an in-memory database and four fictional events. It checks the result and exits without opening a host port.

```text
Before training: film-B -> film-C
After training:  film-C -> film-B
```

For a live app, [start a persistent server](#run-with-docker) and [connect your shop](examples/shop.ts). Coding assistants can use the [integration skill](skills/open-recommender/SKILL.md) and [llms.txt](https://open-recommender.github.io/open-recommender/llms.txt).

## Embed the engine

[Node.js](https://open-recommender.github.io/open-recommender/embedded/#nodejs) · [Python](https://open-recommender.github.io/open-recommender/python/) · [Rust](https://open-recommender.github.io/open-recommender/embedded/#rust) · [Go](https://open-recommender.github.io/open-recommender/embedded/#go) · [Java](https://open-recommender.github.io/open-recommender/embedded/#java)

Use the guide for commands tied to the documentation build, including the temporary Node.js CI archive. The following instructions build locally.

[Run the Node example](examples/embedded.mjs) · [Reproduce inference timings](benchmarks/README.md#embedded-recommendation-latency)

For Rust, follow the [Rust example](https://open-recommender.github.io/open-recommender/embedded/#rust). For Python, [install from source](#use-python). For Node.js, start in a local checkout of this repository.

Use Node 26.15, pnpm 12.29 and stable Rust with rustup to build the Node.js ESM package from a checkout.

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.130
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:engine
pnpm build:core
npm pack ./core --ignore-scripts
```

Install the resulting `open-recommender-core-1.0.0.tgz` in your app with `npm install /path/to/open-recommender-core-1.0.0.tgz`.

Save this as `recommend.mjs` in your app and run `node recommend.mjs`. Expect C followed by B.

```js
import { Recommender } from '@open-recommender/core'

const model = await Recommender.fit([
  ['A', 'B'],
  ['A', 'C'],
])
try {
  console.log(model.recommend(['A'], { limit: 2, excluded: [] })) // ['C', 'B']
} finally {
  model.dispose()
}
```

Prefer `model.save(path)` and `await Recommender.load(path)` for Node.js files. Wasm supports snapshots up to 512 MiB. Native Rust, Python, Go and Java can stream larger models. Both use the same v1 format and SHA-256 checksum. Load only trusted files; the checksum does not authenticate their source. Viewer histories are not included and must be stored separately. See the [core README](core/README.md#save-and-restore) for a file example.

See the [embedded engine guide](https://open-recommender.github.io/open-recommender/embedded/) for scored results, the Rust example and the Git dependency fallback.

### Use Python

Python v1.0.0 supports CPython 3.10–3.14 and is installed from the `main` checkout using Rust 1.100.1. It is not published to a registry.

```sh
python -m pip install ./python
```

```python
from open_recommender import Recommender

model = Recommender.fit([['A', 'B'], ['A', 'C']], profile='ml1m')
print(model.recommend(['A'], limit=2, excluded=[]))  # ['C', 'B']
```

The [Python guide](site/src/content/docs/docs/python.mdx) covers scored recommendations, saving models and connecting to the HTTP server.

## Run with Docker

Start Docker and open a Bash or Zsh terminal with Git and curl installed. Use a fresh volume named `recommender` and leave port 8787 free.

Use Git and Docker. If you already have a checkout, run the build command from its root.

```sh
git clone https://github.com/open-recommender/open-recommender.git
cd open-recommender
docker build -t open-recommender:local .
```

Once the image is ready, generate separate backend and admin keys and start the server.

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

Keep both keys private. Use the [API guide](https://open-recommender.github.io/open-recommender/api/) to send events and request recommendations. Stop the server with `docker stop open-recommender`. The `recommender` volume keeps your database.

Use `GET /livez` to check the process and `GET /readyz` to route traffic. Both return an empty 204 on success and require no key. Set `MAX_IN_FLIGHT` per instance (default 1024) after load testing. See the [operations guide](https://open-recommender.github.io/open-recommender/operations/) for overload and recovery.

### Install the TypeScript SDK

Follow the [SDK walkthrough](https://open-recommender.github.io/open-recommender/sdk/) to build the package from source, record a watch and check the returned IDs. Keep both keys out of browser code.

### Compare or import interaction history

The [data guide](site/src/content/docs/docs/data.mdx) includes a JSONL example. Compare a historical cutoff offline with no API key. Use a separate file with interactions from the last 28 days to import into the running server. Use `occurredAt` for new events and files. Existing databases require no conversion.

```sh
docker run --rm -i --network none open-recommender:local node scripts/compare.ts - 2026-12-08T00:00:00Z < history.jsonl
docker exec -i open-recommender node scripts/import.ts - < recent.jsonl
```

### Choose a database

SQLite is the default. To use PostgreSQL, MySQL or MariaDB, export a `DATABASE_URL` for a dedicated database and add `-e DATABASE_URL` to `docker run`. Use `postgresql://`, `mysql://` or `mariadb://`. A supplied URL takes precedence over `DB_PATH`. The server creates its own `reco_` tables. Changing the URL does not move existing data.

For multiple server instances, point them at the same PostgreSQL database and use the same PCTM profile. PostgreSQL can serve concurrent recommendations for one project when requests omit the idempotency key and the project has no recommendation quota. Writes, retries with a key and quota checks still take an exclusive project lock. Measure latency with your database and network before adding instances.

To move a self-hosted SQLite project, stop all writers and take a fresh standalone backup with `scripts/snapshot.ts backup` while `DATABASE_URL` is unset. Then set `DATABASE_URL` for the empty destination and run `node scripts/migrate.ts SNAPSHOT` before its first server start. See the [SQLite transfer guide](site/src/content/docs/docs/operations.mdx#move-a-sqlite-project) for Docker commands and checks before switching traffic.

See [database configuration](site/src/content/docs/docs/operations.mdx) for TLS, backups and Docker networking. You can also keep your application's data store separate and call the HTTP API from your backend.

## Develop locally

Use Node 26.15, pnpm 12.29, stable Rust with rustup, and OpenSSL.

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.130
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:engine
export API_KEY=$(openssl rand -hex 32)
export ADMIN_KEY=$(openssl rand -hex 32)
pnpm start
```

The server uses Drizzle ORM with Node’s built-in SQLite driver, `pg` for PostgreSQL and `mysql2` for MySQL and MariaDB. We pin the 1.0.0-rc.6 release candidate for `node:sqlite` support. We use the unmodified npm package. Its type declarations reference three missing builder types. `pnpm check` accepts only the [exact three upstream diagnostics](scripts/check-server-types.ts) while checking the other server declarations. Running `tsc --noEmit` directly reports those three errors.

By default the development server binds to `127.0.0.1:8787` and stores data in `recommender.sqlite`. Stop any Docker instance using this port first.

Each successful interaction affects the next request. After opt-in, returning users get full-catalogue [PCTM](https://arxiv.org/abs/2608.19833) rankings using MovieLens 1M by default. Set `PCTM_PROFILE` before starting the server and train again to switch profiles. `ml1m` and `ml20m` use up to 200 recent interactions. `beauty`, `sports` and `toys` use up to 50. Items the user interacted with in the last 28 days are excluded. Users without history and projects without an active model use seven-day popularity and the starter list. Maintenance refreshes popularity hourly.

Back up existing databases before upgrading. Opening a v2 file upgrades it to v3 in a transaction and preserves signed JSON rows until the next training run. Allow temporary space for a copy of the model table and its transaction log. New training writes binary rows. Opening a v1 file migrates it to v3, preserves interactions, usage and opt-in, and retires the old truncated model. Run `POST /admin/train` or let maintenance rebuild an opted-in project. A user who has interacted with every item in the training catalogue can get an empty list.

- `pnpm compare history.jsonl 2026-12-08T00:00:00Z` compares PCTM with seven-day popularity in memory. Check `allRequests` for cold starts and empty lists, then `paired` for how many viewers each method served better. The [data guide](site/src/content/docs/docs/data.mdx) includes a sample file.
- Add `--validate-from 2026-12-05T00:00:00Z` to choose a baseline on the previous three days. Check `validation.test` to see how PCTM compares with the chosen baseline on later interactions.
- `pnpm run import history.jsonl` sends recent records through the same API. Use stable event IDs and timestamps when resuming.
- `POST /admin/train` enables personalization. The service refreshes a changed model weekly. `DELETE /admin/model` turns it off without erasing interactions.
- `pnpm --filter @open-recommender/site dev` serves the demo and docs at `/demo/` and `/docs/`. Korean pages start at `/ko/demo/` and `/ko/docs/`. The default build uses fictional watch histories. See the [experiment guide](benchmarks/README.md) to reproduce the KuaiRand demo.
- `pnpm build:docs` builds and checks the standalone GitHub Pages site in `dist/docs`. Edit the shared [Markdown sources](site/src/content/docs/docs). Only the guides, their search index, the OpenAPI file and static assets are published after checks on main.
- `pnpm build:sdk` builds the server-side TypeScript SDK in `sdk/dist`.
- `bash scripts/pack-embedded.sh` builds the Node and Rust packages from a clean checkout, tests the Node tarball offline and writes both packages and checksums to `dist/embedded/<commit>/`. It publishes nothing.

## Backup and restore

For PostgreSQL, MySQL or MariaDB, use the engine’s backup tools or your provider’s snapshots. Restore to an isolated instance of the same engine. Follow the [recovery guide](site/src/content/docs/docs/operations.mdx) to reapply viewer deletions, item blocks and later watches before switching traffic.

For SQLite, take an online snapshot from the Docker instance above and restore it to a separate file for verification.

```sh
docker exec open-recommender node scripts/snapshot.ts backup /data/backup.sqlite
docker run --rm -v recommender:/data -e DB_PATH=/data/restored.sqlite \
  open-recommender:local node scripts/snapshot.ts restore /data/backup.sqlite
```

Keep an encrypted copy outside the volume. For a local development server, run the same commands on the host.

```sh
node scripts/snapshot.ts backup /safe/path/backup.sqlite
DB_PATH=/new/path/restored.sqlite node scripts/snapshot.ts restore /safe/path/backup.sqlite
```

Use a fresh path on a filesystem that supports hard links for each output. Restore the single snapshot file directly from read-only storage if needed. The snapshot contains private data and project secrets. Protect it, apply deletion requests made after the backup, and verify the restored database in isolation before switching `DB_PATH`. Rotating the environment keys requires a restart.

## Check changes

`pnpm check` runs TypeScript 7 across the workspace and checks Astro templates with `astro check`. The Astro checker requires TypeScript 6 in the site workspace. The site uses Astro’s default `skipLibCheck` for declaration files.

The full demo build targets the local preview at `http://localhost:4321`. Set `SITE_URL` to the deployment origin before running `pnpm build:site` for another host. The documentation build always uses the GitHub Pages URL.

```sh
cargo test --locked --workspace
pnpm build
pnpm check
pnpm test
pnpm lint
docker build -t open-recommender:local .
pnpm test:docker
pnpm test:databases
```

`pnpm test:databases` uses disposable loopback containers for PostgreSQL 18, MySQL 8.4 and MariaDB 11.8. It compares ordered PCTM results and fallback lists with SQLite and checks concurrent retries, quotas, tenant isolation, model changes and deletion. It also forces a write failure in the last table of a SQLite transfer, verifies rollback, and checks that a successful retry preserves recommendation order, deletion markers and usage. Run `pnpm test:databases postgres` for a single engine.

Each run backs up the database, replaces the application container, then restores the backup into a fresh database container. The same SDK checks run on the original and restored databases. They cover watch and recommendation retries, deletion and block requests, replay of later events, retraining and usage counts.

To add an engine, implement the [project store](api/store.ts). The [Drizzle connections](api/network-db.ts) share [transaction rules](api/network.ts) and parameterized SQL across the network drivers. The synchronous SQLite store keeps its prepared statements. Both paths use the same [watch rules](api/policy.ts), [PCTM scoring and model validation](api/ranking.ts). Add the engine to the [database tests](scripts/test-databases.sh) and run the same [contract](scripts/test-databases.ts) before documenting support.

Run `z3 -T:10 proofs/storage.smt2` for the storage model. Expect six `sat`, `unsat` pairs. They cover charging under serialized retries, shared SQLite commits and replay after a lost response, stale publication after a change, retention of late and future watches, and the popularity order when moving SQLite ranks to a descending sort. The model assumes atomic transactions, project locks and collision-free hashes. The integration tests exercise the drivers and database engines separately.

Run `z3 -T:10 proofs/postgres.smt2` for two concurrent recommendations and one exclusive project change. Expect two `sat`, `unsat` pairs. Under PostgreSQL lock compatibility and atomic counter updates, the model checks that each committed request adds one and that a writer cannot publish between model lookup and eligibility checks. It assumes one billing period and no overflow. It does not prove SQL execution, fairness or deadlock freedom.

The required checks also run the [authors’ PCTM code on synthetic histories](benchmarks/README.md#reproduce-locally) and [verify the score reduction](engine/README.md#verification-scope). Python also provides an embedded engine and HTTP client. If your model predates v0.23, run `POST /admin/train` once after upgrading to regenerate its transition scores.

Lint also uses ShellCheck and cargo-deny. The Docker test starts a disposable instance on loopback and checks ingestion, training, watch exclusion, restart and restoration. See [formal verification](engine/README.md) for the exact bounds on the ranking proof.

## Prepare a local release

Run `pnpm release:prepare` from a clean checkout with Docker configured to build and run both Linux arm64 and amd64. It builds from the committed source, loads each image archive and tests it with the same packed SDK in an isolated app. The test sends 100 concurrent retries per endpoint and checks usage before and after restart and restore.

Each reloaded server image also runs against the three disposable database engines. The script compares the Wasm module and JS bindings in both reloaded images. It uses that engine for the test suite and bilingual demo. It builds `site.tar.gz` for a web root with fictional data and `docs.tar.gz` for the documentation at `/open-recommender/`. The research snapshot stays local.

`dist/releases/<commit>/` contains both sites, the source, SDK, Docker archives, API specification, license, revision and checksums. Run `shasum -a 256 -c SHA256SUMS` in that directory to check the files. The command uses the SDK version and creates no Git tags or public uploads. Keep the checkout clean for verification.

## Verify an official release

Run `pnpm release:check` in the same checkout with jq and an authenticated GitHub CLI. It compares the full checksum list and source archive, then checks the latest lint and formal workflow attempts for that commit on the upstream `main` branch. A missing step, skipped check or unavailable Anneal receipt stops verification.

GitHub retains all three receipts for 30 days. Keep the verified receipts, workflow links and package checksums from `dist/verification/<commit>/` with your release records. The command only reads from GitHub. It does not publish or sign the files.

## License

Apache 2.0 for the software. KuaiRand data and derived experiment results have [separate terms](benchmarks/README.md).
