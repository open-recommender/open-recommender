#!/usr/bin/env bash
set -euo pipefail

# Mutate a real receipt so a verifier format change cannot make these tests vacuous.
bash scripts/check-receipt.sh "$1" >/dev/null
bad=$(mktemp)
trap 'rm -f -- "$bad"' EXIT
for mutation in \
  '.selected[0].body_index = 1' \
  '.configuration.cfg = ["test"]' \
  '.sources[0].sha256 = "stale"' \
  '.audit.theorem = "Proof.other"' \
  '.audit.replay = false' \
  '.audit.sorryDeclarations = ["admission"]' \
  '.deferred += ["unreviewed"]' \
  '., .'; do
  jq "$mutation" "$1" >"$bad"
  if bash scripts/check-receipt.sh "$bad" >/dev/null; then
    echo "Accepted an invalid receipt: $mutation" >&2
    exit 1
  fi
done
