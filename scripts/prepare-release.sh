#!/usr/bin/env bash
set -euo pipefail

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

mkdir -p dist/releases
stage=$(mktemp -d "$PWD/dist/releases/.stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
out="$stage/files"
mkdir "$out"
printf '%s\n' "$revision" >"$out/REVISION"

# Build from a clean source archive so ignored files never enter the package.
git archive --format=tar.gz --prefix=open-recommender/ "$revision" >"$out/source.tar.gz"
tar -xzf "$out/source.tar.gz" -C "$stage"
cd "$stage/open-recommender"
cp LICENSE openapi.yaml "$out"
pnpm --filter @open-recommender/open-recommender --filter @open-recommender/sdk \
  install --frozen-lockfile --ignore-scripts
pnpm --filter @open-recommender/sdk pack --out "$out/sdk.tgz"
version=$(node -p 'require("./sdk/package.json").version')

for arch in arm64 amd64; do
  export DOCKER_DEFAULT_PLATFORM="linux/$arch"
  image="open-recommender:$version-${revision:0:12}-$arch"
  if docker image inspect "$image" >/dev/null 2>&1; then
    echo "Image already exists locally: $image" >&2
    exit 1
  fi
  docker build --platform "$DOCKER_DEFAULT_PLATFORM" -t "$image" \
    --label "org.opencontainers.image.revision=$revision" \
    --label "org.opencontainers.image.version=$version" \
    --output "type=docker,dest=$stage/$arch.tar" .
  gzip -n <"$stage/$arch.tar" >"$out/$arch.tar.gz"
  rm "$stage/$arch.tar"
  docker image load -i "$out/$arch.tar.gz"
  (
    trap 'docker image rm "$image" >/dev/null' EXIT
    test "$(docker image inspect "$image" --format '{{.Os}}/{{.Architecture}}')" = "$DOCKER_DEFAULT_PLATFORM"
    bash scripts/docker-test.sh "$image" "$out/sdk.tgz"
  )
done

cd "$out"
shasum -a 256 REVISION LICENSE openapi.yaml sdk.tgz ./*.tar.gz >SHA256SUMS
mv "$out" "$destination"
echo "Prepared v$version at $destination"
