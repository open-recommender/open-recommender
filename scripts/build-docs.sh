#!/usr/bin/env bash
set -euo pipefail

# Stage only the documents and their assets. A local demo can contain private data.
root="$PWD"
mkdir -p site/.tools
stage=$(mktemp -d site/.tools/docs.XXXXXXXX)
trap 'rm -r "$stage"' EXIT
mkdir -p "$stage"/{static,src/content/docs/ko,src/styles}
cp site/astro.config.ts "$stage/"
cp site/src/SdkSearch.astro "$stage/src/"
cp site/static/{logo.svg,tables.js} "$stage/static/"
cp site/src/content.config.ts "$stage/src/"
cp site/src/styles/{docs.css,posters.webp} "$stage/src/styles/"
for locale in '' 'ko/'; do
  guides="site/src/content/docs/${locale}docs"
  cp "$guides"/{index,training,embedded,ranking,sdk,python,api,data,operations,integration,results,project}.mdx "$guides/troubleshooting.md" \
    "$stage/src/content/docs/$locale"
done
cp site/src/content/docs/docs/_{Flow,Cutoff,LocalServer,Install}.astro "$stage/src/content/docs/"
# Keep the demo's imports relative to its original source.
ln -s "$root/site/src/content/docs/docs/_Play.tsx" "$stage/src/content/docs/_Play.tsx"
ln -s "$root/site/src/content/docs/docs/_Lesson.tsx" "$stage/src/content/docs/_Lesson.tsx"
ln -s "$root/site/src/content/docs/docs/_Latency.astro" "$stage/src/content/docs/_Latency.astro"
ln -s "$root/site/src/content/docs/docs/_Scale.astro" "$stage/src/content/docs/_Scale.astro"
ln -s "$root/site/src/content/docs/docs/_Quality.astro" "$stage/src/content/docs/_Quality.astro"
cp openapi.yaml site/llms.txt skills/open-recommender/SKILL.md "$stage/static/"
(
  cd "$stage"
  DOCS_ONLY=1 "$root/site/node_modules/.bin/astro" build --outDir "$root/dist/docs"
)
