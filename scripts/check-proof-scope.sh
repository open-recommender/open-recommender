#!/usr/bin/env bash
set -euo pipefail

# Inventory ordinary rustfmt declarations, excluding unit tests. This is a
# review reminder, not a Rust parser or evidence of proof reachability.
actual=$(mktemp)
trap 'rm -f -- "$actual"' EXIT
git ls-files -z -- 'engine/src/*.rs' 'python/src/*.rs' |
  while IFS= read -r -d '' file; do
    awk '
      /^[[:space:]]*#\[test\]/ { test = 1; next }
      /^[[:space:]]*(pub(\([^)]*\))? +)?((const|async|unsafe) +)*fn +/ {
        if (!test) {
          sub(/^.*fn +/, "")
          sub(/[^[:alnum:]_].*$/, "")
          print FILENAME, $0
        }
        test = 0
      }
    ' "$file"
  done >"$actual"
diff -u <(awk -F ' *[|] *' '
  $2 ~ /\.rs$/ {
    n = split($3, names, /, */)
    for (i = 1; i <= n; i++) print $2, names[i]
  }
' proofs/README.md | LC_ALL=C sort) <(LC_ALL=C sort "$actual")
