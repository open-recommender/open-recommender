#!/usr/bin/env bash
set -euo pipefail

# Run from a clean checkout with the Wasm toolchain installed.
revision=$(git rev-parse HEAD)
if [[ -n $(git status --porcelain) ]]; then
  echo 'Commit changes before building the embedded release.' >&2
  exit 1
fi
out="$PWD/dist/embedded/$revision"
mkdir -p "$out"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
version=$(node -p 'require("./core/package.json").version')
crate="recommender-engine-$version.crate"
package="open-recommender-core-$version.tgz"

pnpm build:engine
pnpm build:core
npm pack ./core --ignore-scripts --pack-destination "$stage" --silent
cp examples/embedded.mjs "$stage/"
(
  cd "$stage"
  echo '{"private":true,"type":"module"}' >package.json
  npm install --offline --ignore-scripts --no-fund --no-audit "./$package"
  node embedded.mjs export
)
cargo run --locked -p recommender-engine --example snapshot -- "$stage"
(cd "$stage" && node embedded.mjs verify)

cargo package --locked -p recommender-engine --target-dir "$stage/target"
cp "$stage/target/package/$crate" "$stage/$package" LICENSE "$out/"
printf '%s\n' "$revision" >"$out/REVISION"
(
  cd "$out"
  shasum -a 256 REVISION LICENSE "$package" "$crate" >SHA256SUMS
  shasum -a 256 -c SHA256SUMS
)
