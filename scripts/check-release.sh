#!/usr/bin/env bash
set -euo pipefail
bash scripts/check-versions.sh

repo=open-recommender/open-recommender
revision=$(git rev-parse HEAD)
release="dist/releases/$revision"
worktree=$(git status --porcelain)
if [[ -n "$worktree" || ! -d "$release" ]]; then
  echo 'Run pnpm release:prepare from a clean checkout first.' >&2
  exit 1
fi

version=$(node -p 'require("./core/package.json").version')
# Recompute the complete manifest. Checking only the supplied entries allows omissions.
(
  cd "$release"
  # Reject extras as well as missing files before the release directory is uploaded.
  shopt -s dotglob nullglob
  files=(*)
  [[ ${#files[@]} == 15 ]] || {
    echo 'Unexpected release files' >&2; exit 1
  }
  for file in "${files[@]}"; do
    [[ -f "$file" && ! -L "$file" ]] || exit 1
  done
  printf '%s\n' "$revision" | cmp - REVISION
  shasum -a 256 REVISION LICENSE openapi.yaml sdk.tgz \
    "open-recommender-core-$version.tgz" "recommender-engine-$version.crate" \
    open-recommender-java.jar open-recommender-java.pom \
    ./amd64.tar.gz ./arm64.tar.gz ./docs.tar.gz ./go-module.tar.gz ./site.tar.gz ./source.tar.gz | cmp - SHA256SUMS
)
git archive --format=tar.gz --prefix=open-recommender/ "$revision" | cmp - "$release/source.tar.gz"
git archive --format=tar.gz --prefix=open-recommender-go/ "$revision:portable/go" | cmp - "$release/go-module.tar.gz"
cmp portable/java/pom.xml "$release/open-recommender-java.pom"
unzip -p "$release/open-recommender-java.jar" pctm.wasm | cmp - portable/go/pctm.wasm
cmp LICENSE "$release/LICENSE"
cmp openapi.yaml "$release/openapi.yaml"

stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
check_workflow() {
  local name=$1 run attempt
  shift
  echo "Checking $name for $revision"
  gh api --hostname github.com \
    "repos/$repo/actions/workflows/$name.yml/runs?branch=main&event=push&head_sha=$revision&per_page=1" |
    jq -e --arg sha "$revision" --arg repo "$repo" --arg name "$name" '
      .workflow_runs[0] |
      if .repository.full_name == $repo and .head_repository.full_name == $repo
        and .path == ".github/workflows/\($name).yml" and .head_sha == $sha
        and .head_branch == "main" and .event == "push"
        and .status == "completed" and .conclusion == "success"
      then {id, run_attempt, head_sha, html_url}
      else error("Missing successful main push for \($name) at \($sha)") end
    ' >"$stage/$name.json"
  run=$(jq -er .id "$stage/$name.json")
  attempt=$(jq -er .run_attempt "$stage/$name.json")
  gh api --hostname github.com "repos/$repo/actions/runs/$run/attempts/$attempt/jobs?per_page=100" |
    jq -e --arg name "$name" --slurpfile runs "$stage/$name.json" --args '
      $runs[0] as $run |
      [.jobs[] | select(.name == $name)] |
      if length == 1 and (.[0] |
        .head_sha == $run.head_sha and .run_id == $run.id and .run_attempt == $run.run_attempt
        and .status == "completed" and .conclusion == "success"
        and all(.steps[]; .status == "completed" and .conclusion == "success")
        and ($ARGS.positional - [.steps[].name] == []))
      then .[0].html_url
      else error("Missing, skipped or unsuccessful \($name) checks") end
    ' "$@"
}

check_workflow lint 'Run bash scripts/check-versions.sh' 'Run cargo test --locked --no-default-features' 'Run cargo test --workspace --locked' 'Run pnpm build' 'Run pnpm build:docs' \
  'Retain checked Python distributions' 'Check out the PCTM reference' 'Compare Rust and Wasm with Spotify PCTM' \
  'Run pnpm check' 'Run pnpm test' 'Run bash scripts/pack-embedded.sh' 'Run bash scripts/pack-python.sh' 'Run pnpm test:docker' 'Run pnpm test:databases' 'Run pnpm lint' 'Run pnpm run audit:deps'
check_workflow formal 'Check general Lean contracts' 'Run bash scripts/check-proof-scope.sh' 'Run kani proofs/ranking.rs --exact --harness ranking_contract' \
  'Verify binary32 scoring and sweep log evidence' 'Verify PCTM score equivalence over the reals' 'Verify transactional storage contracts' \
  'Verify production bounds and snapshot contracts' 'Verify production predicates with Anneal' \
  'Reject invalid proof receipts' 'Save verified receipts'

check_workflow portable 'Run sh portable/check.sh' 'Run sh portable/build-wasm.sh'

lint_run=$(jq -er .id "$stage/lint.json")
lint_attempt=$(jq -er .run_attempt "$stage/lint.json")
gh run download "$lint_run" --repo "github.com/$repo" --name "python-linux-x64-$lint_attempt" --dir "$stage/linux"
(
  cd "$stage/linux"
  printf '%s\n' "$revision" | cmp - REVISION
  shopt -s nullglob dotglob
  files=(*)
  wheels=(./open_recommender-"$version"-cp310-abi3-manylinux*_x86_64.whl)
  [[ ${#files[@]} == 4 && ${#wheels[@]} == 1 ]]
  shasum -a 256 REVISION "${wheels[0]}" "./open_recommender-$version.tar.gz" | cmp - SHA256SUMS
)
run=$(jq -er .id "$stage/formal.json")
attempt=$(jq -er .run_attempt "$stage/formal.json")
gh run download "$run" --repo "github.com/$repo" --name "proofs-$attempt" --dir "$stage/proof"
for unit in eligibility prior policy; do
  bash scripts/check-receipt.sh "$stage/proof/$unit-receipt.json" "$unit"
done
evidence="dist/verification/$revision/$run-$attempt"
mkdir -p "$evidence/python-linux-x64"
cp "$stage/linux/"* "$evidence/python-linux-x64/"
cp "$stage/lint.json" "$stage/formal.json" "$stage/proof/"{eligibility,prior,policy}-receipt.json "$release/SHA256SUMS" "$evidence/"
echo "Checked $revision. Evidence saved in $evidence."
