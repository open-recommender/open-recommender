# Contributing

Issues and pull requests are welcome. For a bug report, include the steps to reproduce it, the expected and actual behavior, and relevant versions. Please remove keys and private data from examples and logs.

## Set up

Follow [Develop locally](README.md#develop-locally) for the required Node, pnpm, Rust and Wasm tools and the commands to build the engine and start the server. The repository contains the API in `api/`, the Rust engine in `engine/`, the TypeScript SDK in `sdk/`, and the demo and documentation in `site/`.

## Dependency updates

For each updated direct dependency, link the official release notes or migration guide in the PR. Check the affected imports, configuration and runtime behavior against that version. Record the checks you ran and any remaining exceptions. Apply the same review to Dependabot updates before merging.

## Check your changes

Run the checks relevant to your change from the repository root. The [full check list](README.md#check-changes) includes Rust tests, build, type checks, tests, lint and Docker/database integration tests. Documentation changes can be checked with `pnpm build:docs`; update both English and Korean pages when applicable. UI changes should follow [DESIGN.md](DESIGN.md).

Open a pull request describing the change and how you checked it. The software is licensed under [Apache 2.0](LICENSE); the benchmark data and derived results have [separate terms](benchmarks/README.md).
