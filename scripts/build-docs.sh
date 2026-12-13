#!/usr/bin/env bash
set -euo pipefail

# Stage only the documents and their assets. A local demo can contain private data.
root="$PWD"
mkdir -p site/.tools
stage=$(mktemp -d site/.tools/docs.XXXXXXXX)
trap 'rm -r "$stage"' EXIT
mkdir -p "$stage"/{public,src/content/docs,src/styles}
cp site/astro.config.ts "$stage/"
cp site/public/logo.svg "$stage/public/"
cp site/src/content.config.ts "$stage/src/"
cp site/src/styles/docs.css "$stage/src/styles/"
cp site/src/content/docs/docs/{index.mdx,ranking.md,sdk.mdx,api.mdx,data.md,operations.md,troubleshooting.md} "$stage/src/content/docs/"
cp openapi.yaml "$stage/public/"
(
  cd "$stage"
  DOCS_ONLY=1 "$root/site/node_modules/.bin/astro" build --outDir "$root/dist/docs"
)
