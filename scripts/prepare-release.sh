#!/usr/bin/env bash
set -euo pipefail
bash scripts/check-versions.sh

if [[ -n $(git status --porcelain) ]]; then
  echo 'Commit or set aside local changes before preparing a release.' >&2
  exit 1
fi
revision=$(git rev-parse HEAD)
destination="$PWD/dist/releases/$revision"
if [[ -e "$destination" ]]; then
  echo "Release already exists at $destination" >&2
  exit 1
fi

version=$(node -p 'require("./sdk/package.json").version')
core_version=$(node -p 'require("./core/package.json").version')
crate="recommender-engine-$core_version.crate"
core="open-recommender-core-$core_version.tgz"
mkdir -p dist/releases
stage=$(mktemp -d "$PWD/dist/releases/.stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
out="$stage/files"
mkdir "$out"
printf '%s\n' "$revision" >"$out/REVISION"

# Build from a clean source archive so ignored files never enter the package.
cargo package --locked -p recommender-engine --target-dir "$stage/target"
cp "$stage/target/package/$crate" "$out/"
git archive --format=tar.gz --prefix=open-recommender/ "$revision" >"$out/source.tar.gz"
git archive --format=tar.gz --prefix=open-recommender-go/ "$revision:portable/go" >"$out/go-module.tar.gz"
tar -xzf "$out/source.tar.gz" -C "$stage"
cd "$stage/open-recommender"
cp LICENSE openapi.yaml "$out"
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @open-recommender/sdk pack --out "$out/sdk.tgz"
mvn -B -f portable/java/pom.xml package
cp "portable/java/target/open-recommender-$version.jar" "$out/open-recommender-java.jar"
cp portable/java/pom.xml "$out/open-recommender-java.pom"
bash scripts/check-portable-release.sh "$out"

prepare_image() (
  arch=$1
  export DOCKER_DEFAULT_PLATFORM="linux/$arch"
  image="open-recommender:$version-${revision:0:12}-$arch"
  if docker image inspect "$image" >/dev/null 2>&1; then
    echo "Image already exists locally: $image" >&2
    exit 1
  fi
  docker build --platform "$DOCKER_DEFAULT_PLATFORM" -t "$image" \
    --label "org.opencontainers.image.revision=$revision" \
    --label "org.opencontainers.image.version=$version" .
  trap 'docker image rm "$image" >/dev/null 2>&1 || true' EXIT
  built=$(docker image inspect "$image" --format '{{.Id}}')
  docker image save "$image" | gzip -n >"$out/$arch.tar.gz"
  docker image rm "$image" >/dev/null
  docker image load -i "$out/$arch.tar.gz"
  test "$(docker image inspect "$image" --format '{{.Id}} {{.Os}}/{{.Architecture}}')" = "$built $DOCKER_DEFAULT_PLATFORM"
  # Read the exact module and its JS bindings after reloading the image.
  for file in engine/dist/engine_bg.wasm engine/dist/engine.js engine/dist/engine.d.ts; do
    docker run --pull never --rm --network none "$image" cat "$file" >"$stage/${file##*/}"
    if [[ "$arch" == arm64 ]]; then
      mv "$stage/${file##*/}" "$file"
    else
      cmp "$stage/${file##*/}" "$file"
    fi
  done
  bash scripts/docker-test.sh "$image" "$out/sdk.tgz"
  DATABASE_TEST_IMAGE="$image" bash scripts/test-databases.sh
)

mkdir -p engine/dist
prepare_image arm64
prepare_image amd64

# Test and bundle the browser demo with the engine from the server images.
shasum -a 256 engine/dist/engine_bg.wasm
pnpm build:core
npm pack ./core --ignore-scripts --pack-destination "$out"
test -f "$out/$core"
cp examples/embedded.mjs "$stage/"
(
  cd "$stage"
  echo '{"private":true,"type":"module"}' >package.json
  npm install --offline --ignore-scripts --no-audit --no-fund "$out/$core"
  node embedded.mjs export
)
cargo run --locked -p recommender-engine --example snapshot -- "$stage"
(cd "$stage" && node embedded.mjs verify)
pnpm test
LOCAL_KUAIRAND=0 pnpm build:site
pnpm build:docs
export COPYFILE_DISABLE=1
tar -czf "$out/site.tar.gz" -C site/dist .
tar -czf "$out/docs.tar.gz" -C dist/docs .

cd "$out"
shasum -a 256 REVISION LICENSE openapi.yaml sdk.tgz "$core" "$crate" open-recommender-java.jar open-recommender-java.pom ./*.tar.gz >SHA256SUMS
mv "$out" "$destination"
echo "Prepared v$version at $destination"
