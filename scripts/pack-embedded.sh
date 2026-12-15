#!/usr/bin/env bash
set -euo pipefail

# Run from a clean checkout with the Wasm toolchain installed.
cd "$(dirname "$0")/.."
revision=$(git rev-parse HEAD)
if [[ -n $(git status --porcelain) ]]; then
  echo 'Commit changes before building the embedded release.' >&2
  exit 1
fi
out="$PWD/dist/embedded/$revision"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
version=$(node -p 'require("./core/package.json").version')
crate="recommender-engine-$version.crate"
core="open-recommender-core-$version.tgz"
sdk_version=$(node -p 'require("./sdk/package.json").version')
sdk="open-recommender-sdk-$sdk_version.tgz"

pnpm build:engine
pnpm build:core
pnpm build:sdk
npm pack ./core ./sdk --ignore-scripts --pack-destination "$stage"
tsc="$PWD/node_modules/.bin/tsc"
cp examples/embedded.mjs "$stage/"
(
  cd "$stage"
  echo '{"private":true,"type":"module"}' >package.json
  npm install --offline --ignore-scripts --no-fund --no-audit "./$core" "./$sdk"
  cat >consumer.ts <<'TS'
import { Recommender, type Profile } from '@open-recommender/core'
import { OpenRecommender, RecommendationError } from '@open-recommender/sdk'

export async function useBoth(client: OpenRecommender, profile: Profile, error: RecommendationError) {
  const event: { eventId: string, duplicate: boolean } = await client.track('user', 'A', {
    occurredAt: '2026-12-01T00:00:00Z', eventId: 'event',
  })
  const remote: string[] = await client.recommend('user', { limit: 2, idempotencyKey: 'query' })
  using model = await Recommender.fit([['A', 'B']], profile)
  using copy = await Recommender.deserialize(model.serialize())
  const scored: [string, number][] = copy.recommendWithScores(['A'], { excluded: ['X'] })
  const local: string[] = copy.recommend(['A'])
  return { event, remote, scored, local, code: error.code, status: error.status }
}
TS
  "$tsc" --ignoreConfig --strict --noEmit --target esnext --module nodenext consumer.ts
  node embedded.mjs export
  node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { OpenRecommender } from '@open-recommender/sdk'

const paths = []
const client = new OpenRecommender({
  baseUrl: 'https://example.invalid',
  apiKey: 'offline-test',
  fetch: async (url, options) => {
    paths.push(new URL(url).pathname)
    assert.equal(options.headers.get('Authorization'), 'Bearer offline-test')
    const body = JSON.parse(options.body)
    assert.equal(body.userId, 'viewer-42')
    return Response.json(body.itemId === 'film-A' ? { duplicate: false } : { items: ['film-B'] })
  },
})
assert.equal((await client.track('viewer-42', 'film-A')).duplicate, false)
assert.deepEqual(await client.recommend('viewer-42', { limit: 10 }), ['film-B'])
assert.deepEqual(paths, ['/v1/events', '/v1/recommendations'])
JS
)
cargo run --locked -p recommender-engine --example snapshot -- "$stage"
(cd "$stage" && node embedded.mjs verify)

cargo package --locked -p recommender-engine --target-dir "$stage/target"
cp "$stage/target/package/$crate" LICENSE "$stage/"
# Consume the packaged crate from outside the workspace.
(
  cd "$stage"
  tar -xzf "$crate"
  mkdir -p consumer/src
  cp "recommender-engine-$version/examples/snapshot.rs" consumer/src/main.rs
  cat >consumer/Cargo.toml <<TOML
[package]
name = "consumer"
version = "0.0.0"
edition = "2024"

[dependencies]
recommender-engine = { path = "../recommender-engine-$version", default-features = false }
TOML
  cargo run --offline --manifest-path consumer/Cargo.toml --target-dir target -- "$stage"
  node embedded.mjs verify
)
printf '%s\n' "$revision" >"$stage/REVISION"
(
  cd "$stage"
  shasum -a 256 REVISION LICENSE "$core" "$sdk" "$crate" >SHA256SUMS
  shasum -a 256 -c SHA256SUMS
)
mkdir -p "$out"
cp "$stage/REVISION" "$stage/LICENSE" "$stage/$core" "$stage/$sdk" "$stage/$crate" "$stage/SHA256SUMS" "$out/"
