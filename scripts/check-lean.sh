#!/usr/bin/env bash
set -euo pipefail

lean --version | grep -F 'version 4.29.0,'
check() {
  local file=$1 theorem=$2 output
  output=$({
    cat "proofs/$file.lean"
    printf '\n#print axioms %s\n' "$theorem"
  } | lean -DwarningAsError=true --stdin) || {
    echo "$output" >&2
    return 1
  }
  echo "$output"
  # Reject admissions and new assumptions, including those in helper theorems.
  case "$output" in
  "'$theorem' does not depend on any axioms") ;;
  "'$theorem' depends on axioms: ["*"]")
    local names
    names=$(printf '%s' "$output" | sed -n 's/^.*depends on axioms: \[\(.*\)\]$/\1/p')
    [[ "$names" =~ ^(propext|Quot.sound|Classical.choice)(,\ (propext|Quot.sound|Classical.choice))*$ ]]
    ;;
  *) return 1 ;;
  esac
}

check Selection Selection.topK
check Training Training.counts
check Sampling Sampling.slots
check Reduction Reduction.split
check Reduction Reduction.lanes
check Retention Retention.rollback

check Sparse Sparse.scores
check Sparse Sparse.candidates
check Sparse Sparse.budget
check Sparse Sparse.truncate
check Snapshot Snapshot.roundTrip

stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
{
  cat proofs/Selection.lean
  sed '/^import Std$/d' proofs/Training.lean
  cat proofs/Vectors.lean
} >"$stage/Compare.lean"
lean -DwarningAsError=true --run "$stage/Compare.lean" >"$stage/expected"
rustc --edition 2024 -Dwarnings proofs/vectors.rs -o "$stage/compare"
"$stage/compare" >"$stage/actual"
test "$(wc -l <"$stage/expected")" -eq 27664
cmp "$stage/expected" "$stage/actual"
