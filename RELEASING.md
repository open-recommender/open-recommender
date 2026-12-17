# Release OpenRecommender

Use a clean checkout of the verified upstream main commit with the pinned toolchains, Docker for both Linux platforms, Go 1.25 or later, JDK 17 or later, Maven, jq and GitHub CLI. Keep OpenAPI, the SDK, Core, Rust and Python versions aligned. Review public package names and account ownership before reserving a version.

## Build and inspect

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
bash scripts/pack-embedded.sh
bash scripts/pack-python.sh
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

Check the package contents, SDK integration, docs, platform tests and all three Anneal receipts. Keep the evidence in `dist/verification`. Stop if any step fails. Published package versions are permanent. Use a new version to correct a bad release.

## Go and Java release assets

The verified GitHub release includes `go-module.tar.gz`, `open-recommender-java.jar` and `open-recommender-java.pom`. The Go archive contains a standalone module and its embedded WASM. Use a local Go module replacement for an extracted archive. Install the Java JAR with its POM using Maven's `install-file` goal. The POM resolves the JVM dependencies. The release check compares the WASM bytes in both packages and the prepare command runs first-recommendation checks in empty consumer projects. Public Go module tags and Maven Central publication can follow after those distribution paths are approved.

## Rehearse an upgrade

Load the previous archive and the candidate for the same architecture. Set `UPGRADE_FROM_IMAGE` to the previous local image name and run `bash scripts/docker-test.sh "$candidate" "$out/sdk.tgz"`. Repeat with the previous SDK tarball. The test writes a disposable SQLite volume with the previous server, then starts the candidate on both that volume and a restored copy. It checks retries, usage, deletions, blocks and ranking. Remove only the test images you loaded.

For v1.0, compare with commit `417901b`. Keep the verified main revision fixed through the registry and container steps. If main moves, recheck the release target before dispatching the container workflow.

## Publish after approval

Use an account with release access to this repository, publish access to the npm scope, and a verified crates.io account. Sign in locally. Keep tokens out of the repository and logs. Publish the same archives that passed the checks.

```sh
gh release create "v$version" "$out"/* --target "$revision" --title "OpenRecommender v$version" --notes-file RELEASE_NOTES.md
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

Install uv, Rust, Node and the workspace dependencies, then run `pnpm build` and `bash scripts/pack-python.sh`. The script tests the source distribution and the current platform’s wheel on CPython 3.10–3.14, exercises the HTTP client against a temporary server and exchanges model bytes with Node and Rust. The source install uses 3.10. The wheel runs on all five versions.

The local files are in `dist/python/<commit>/`. On main, GitHub Actions retains the Linux x86-64 build as a separate artifact for 14 days. The release check verifies the Linux wheel, source archive, revision and manifest in `dist/verification/<commit>/<run>-<attempt>/python-linux-x64/`. Keep platform directories separate and run `shasum -a 256 -c SHA256SUMS` inside each. Neither path publishes to PyPI.

For Python publication, stage one checked source distribution and one wheel per tested platform from the same revision in an empty directory. Run `uvx --from twine==6.2.0 twine check --strict "$python_stage"/*`. Confirm the wheel tags match the target platforms. After separate publishing approval, upload only these files to the verified PyPI project. Test installation in a clean environment and run the [Python example](python/README.md).

Once each registry serves the expected version, replace the corresponding unpublished notices in the package guides and both documentation languages. Keep source instructions available.
