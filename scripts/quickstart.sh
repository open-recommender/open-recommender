#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
image=$(docker build --quiet .)
docker run --rm --network none "$image" node examples/quickstart.ts
