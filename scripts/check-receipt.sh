#!/usr/bin/env bash
set -euo pipefail

digest() {
  shasum -a 256 "$1" | cut -d' ' -f1
}

# Only use receipts from a trusted verifier run for this revision.
rust=$(digest engine/src/eligibility.rs)
spec=$(digest engine/proof/Spec.lean)
proof=$(digest engine/proof/Proof.lean)
jq -es --arg rust "$rust" --arg spec "$spec" --arg proof "$proof" '
  def digest: type == "string" and test("^[0-9a-f]{64}$");
  length == 1 and (.[0] |
    .schema_version == 3 and .status == "selected_unit_verified"
    and .taint_reasons == [] and .spec_warnings == []
    and (.elaboration_sandbox == "linux_bwrap" or .elaboration_sandbox == "linux_landlock_seccomp")
    and (.configuration |
      .target == "x86_64-unknown-linux-gnu" and .edition == "2024"
      and .crate_root == "eligibility.rs" and .crate_name == "eligibility"
      and .declared_source_files == ["eligibility.rs"] and .cfg == [] and .env == {})
    and (.request_sha256 | digest) and (.capture_sha256 | digest)
    and (.specification_manifest_sha256 | digest)
    and (.assumptions | type == "array" and length > 0)
    and .deferred == ["complete review-surface reporting", "source-to-deployed-binary correspondence"]
    and .scope.kind == "selected_unit" and .scope.roots == ["eligible"]
    and [.selected[] | [.path, .body_index]] == [["eligible", 0]]
    and [.census[] | select(.has_body) | [.path, .required, .selected]] == [["eligible", true, true]]
    and .sources == [{relative_path: "eligibility.rs", sha256: $rust}]
    and [.audit.sources[] | select(.role == "specification" and .module == "Spec") | .sourceSha256] == [$spec]
    and [.audit.sources[] | select(.role == "proof" and .module == "Proof") | .sourceSha256] == [$proof]
    and .audit.subject == "Captured.program" and .audit.specification == "Spec.specs"
    and .audit.theorem == "Proof.verify" and .audit.expected == "Expected.claim"
    and .audit.specWarnings == [] and .audit.kernelsPassed == ["con-ron"]
    and .audit.exactType == true and .audit.replay == true
    and (.audit.replayedDeclarations | type == "number" and . > 0)
    and .audit.sorryDeclarations == [] and .audit.axioms == ["propext"]
  )
' "$1"
