#!/usr/bin/env bash
set -euo pipefail

if [[ ! -s benchmarks/dist/demo.json ]]; then
  echo 'Generate the local snapshot as described in benchmarks/README.md first.' >&2
  exit 1
fi

# Keep the research snapshot and its site outside every public build.
LOCAL_KUAIRAND=1 pnpm --filter @open-recommender/site build --outDir .tools/kuairand
cp benchmarks/dist/demo.json site/.tools/kuairand/
