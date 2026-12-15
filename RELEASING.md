# Release OpenRecommender

Use a clean checkout of the verified upstream main commit with the pinned toolchains, Docker for both Linux platforms, jq and GitHub CLI. Match the HTTP SDK version to OpenAPI and the embedded Core version to the Rust crate. These pairs can advance independently. Review public package names and account ownership before reserving a version.

## Build and inspect

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm release:prepare
pnpm release:check
revision=$(git rev-parse HEAD)
out="$PWD/dist/releases/$revision"
version=$(node -p 'require("./sdk/package.json").version')
core_version=$(node -p 'require("./core/package.json").version')
(cd "$out" && shasum -a 256 -c SHA256SUMS)
npm publish "$out/open-recommender-core-$core_version.tgz" --access public --dry-run
npm publish "$out/sdk.tgz" --access public --dry-run
cargo publish --locked -p recommender-engine --dry-run
```

Check the package contents, SDK integration, docs, platform tests and both Anneal receipts. Keep the evidence in `dist/verification`. Stop if any step fails. Published package versions are permanent. Use a new version to correct a bad release.

## Publish after approval

Use an account with release access to this repository, publish access to the npm scope, and a verified crates.io account. Sign in locally. Keep tokens out of the repository and logs. Publish the same archives that passed the checks.

```sh
gh release create "v$version" "$out"/* --target "$revision" --title "OpenRecommender v$version" --notes-file /path/to/reviewed-notes.md
gh workflow run container.yml --ref main -f manifest="$(shasum -a 256 "$out/SHA256SUMS" | cut -d' ' -f1)"
npm publish "$out/open-recommender-core-$core_version.tgz" --access public
npm publish "$out/sdk.tgz" --access public
cargo publish --locked -p recommender-engine
```

Wait for the container workflow and check the image visibility in GitHub Packages. For the first release, make the server package public. Do not advertise an install path until the registry serves it anonymously. If a step fails, check the registry for that exact version before retrying only the missing steps.

## Verify as a consumer

In a fresh project install exact versions and run the examples in the [embedded guide](https://open-recommender.github.io/open-recommender/embedded/). Verify tarball digests against the release manifest. Check that the crate registry checksum matches the packaged crate. Pull the versioned image without credentials on each platform and run the SDK smoke tests against the pulled image.

```sh
docker buildx imagetools inspect "ghcr.io/open-recommender/server:$version"
for arch in arm64 amd64; do
  export DOCKER_DEFAULT_PLATFORM="linux/$arch"
  docker pull "ghcr.io/open-recommender/server:$version"
  bash scripts/docker-test.sh "ghcr.io/open-recommender/server:$version" "$out/sdk.tgz"
done
```

## Python packages

The Python distribution has its own version and release schedule. Install uv, Rust, Node and the workspace dependencies, then run `pnpm build` and `bash scripts/pack-python.sh`. The script tests the source distribution and the current platform’s wheel on CPython 3.10–3.14, exercises the HTTP client against a temporary server and exchanges model bytes with Node and Rust. The source install uses 3.10. The wheel runs on all five versions.

The local files are in `dist/python/<commit>/`. On main, GitHub Actions retains the Linux x86-64 build as a separate artifact for 14 days. Keep platform directories separate and run `shasum -a 256 -c SHA256SUMS` inside each. Neither path publishes to PyPI.
