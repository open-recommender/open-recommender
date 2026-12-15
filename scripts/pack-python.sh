#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n $(git status --porcelain) ]]; then
  echo "Commit changes before packaging Python." >&2
  exit 1
fi
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
out="$PWD/dist/python/$(git rev-parse HEAD)"
mkdir "$stage/files"
uv build python --python 3.12 --out-dir "$stage/files" \
  --config-setting 'maturin.build-args=--compatibility pypi'
if [[ $(uname -s) == Linux ]]; then
  compgen -G "$stage/files/*-manylinux*.whl" >/dev/null || {
    echo 'Expected an audited manylinux wheel' >&2
    exit 1
  }
fi
uv venv --python 3.10 "$stage/source"
uv pip install --python "$stage/source/bin/python" "$stage/files"/*.tar.gz
"$stage/source/bin/python" -I -m unittest discover -s python/tests
for minor in 10 11 12 13 14; do
  uv venv --python "3.$minor" "$stage/wheel-$minor"
  interpreter="$stage/wheel-$minor/bin/python"
  uv pip install --offline --python "$interpreter" "$stage/files"/*.whl
  "$interpreter" -I -m unittest discover -s python/tests
done
"$interpreter" -I python/tests/live.py

# Node writes the input for Rust. Python reads both files and writes the one Node verifies.
node --input-type=module - "$stage" <<'JS'
import { writeFileSync } from 'node:fs'
import { Recommender } from '@open-recommender/core'
const model = await Recommender.fit([['A','B'],['A','C']])
writeFileSync(process.argv[2] + '/node.pctm', model.serialize())
model.dispose()
JS
cargo run --locked -p recommender-engine --example snapshot -- "$stage"
"$interpreter" -I - "$stage" <<'PY'
from pathlib import Path
import sys
from open_recommender import Recommender
directory = Path(sys.argv[1])
model = Recommender.fit([["A","B"],["A","C"]])
for source in ["rust", "node"]:
    data = (directory / (source + ".pctm")).read_bytes()
    if data != model.serialize() or Recommender.deserialize(data).recommend(["A"]) != ["C","B"]:
        raise SystemExit("snapshot mismatch")
(directory / "python.pctm").write_bytes(model.serialize())
PY
node --input-type=module - "$stage" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Recommender } from '@open-recommender/core'
const model = await Recommender.deserialize(readFileSync(process.argv[2] + '/python.pctm'))
assert.deepEqual(model.recommend(['A']), ['C','B'])
model.dispose()
JS
git rev-parse HEAD >"$stage/files/REVISION"
(
  cd "$stage/files"
  shasum -a 256 REVISION ./*.whl ./*.tar.gz >SHA256SUMS
  shasum -a 256 -c SHA256SUMS
)
mkdir -p "$out"
cp "$stage/files/"* "$out/"
