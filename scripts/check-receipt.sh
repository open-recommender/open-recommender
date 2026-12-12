#!/usr/bin/env bash
set -euo pipefail

digest() {
  shasum -a 256 "$1" | cut -d' ' -f1
}

# Run on the receipt created by a successful verifier in the same job.
jq -es \
  --arg rust "$(digest engine/src/eligibility.rs)" \
  --arg spec "$(digest engine/proof/Spec.lean)" \
  --arg proof "$(digest engine/proof/Proof.lean)" '
  length == 1 and (.[0] |
    .schema_version == 3 and .status == "selected_unit_verified"
    and .taint_reasons == [] and .spec_warnings == []
    and (.elaboration_sandbox == "linux_bwrap" or .elaboration_sandbox == "linux_landlock_seccomp")
    and .configuration.target == "x86_64-unknown-linux-gnu"
    and .scope.kind == "selected_unit" and .scope.roots == ["eligible"]
    and [.selected[].path] == ["eligible"]
    and .sources == [{relative_path: "eligibility.rs", sha256: $rust}]
    and [.audit.sources[] | select(.role == "specification" and .module == "Spec") | .sourceSha256] == [$spec]
    and [.audit.sources[] | select(.role == "proof" and .module == "Proof") | .sourceSha256] == [$proof]
    and .audit.exactType == true and .audit.replay == true
    and (.audit.replayedDeclarations | type == "number" and . > 0)
    and .audit.sorryDeclarations == [] and .audit.axioms == ["propext"]
  )
' "$1"
