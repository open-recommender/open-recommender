#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p 'require("./sdk/package.json").version')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
cmp LICENSE engine/LICENSE
cmp LICENSE python/LICENSE
node --input-type=module - "$version" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
const version = process.argv[2]
for (const name of ['sdk', 'core']) {
  const pkg = JSON.parse(readFileSync(name + '/package.json', 'utf8'))
  assert.equal(pkg.name, '@open-recommender/' + name)
  assert.equal(pkg.version, version, name)
}
assert.equal(parse(readFileSync('openapi.yaml', 'utf8')).info.version, version, 'OpenAPI')
JS
for manifest in engine/Cargo.toml python/Cargo.toml; do
  cargo metadata --manifest-path "$manifest" --no-deps --locked --offline --format-version 1 |
    jq -e --arg version "$version" '.packages | length == 1 and .[0].version == $version' >/dev/null || {
      echo "Check $manifest against $version" >&2
      exit 1
    }
done
echo "Release versions agree on $version"
