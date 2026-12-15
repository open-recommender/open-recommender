-- Appended to Selection.lean and Training.lean by check-lean.sh.
def main : IO Unit := do
  for size in [:6] do
    for code in [:3 ^ size] do
      let xs := (List.range size).map fun i => (code / 3 ^ i) % 3
      for mask in [:8] do
        let allowed := Selection.firsts (fun id => mask.testBit id) xs
        for k in [:5] do
          IO.println (allowed.take k)
      for src in [:3] do
        for dst in [:3] do
          for d in [:4] do
            IO.println ((Training.pairs d xs).count (src, dst))
