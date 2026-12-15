import Std

namespace Retention

-- Model the cleanup loop after source IDs have been resolved to valid indices.
def clear (rows : Nat → Option α) (ids : List Nat) : Nat → Option α :=
  ids.foldl (fun current id i => if i = id then none else current i) rows

theorem cleared (rows : Nat → Option α) (ids : List Nat) (i : Nat) :
    clear rows ids i = if i ∈ ids then none else rows i := by
  induction ids generalizing rows with
  | nil => simp [clear]
  | cons id ids ih =>
    unfold clear at *
    rw [List.foldl_cons, ih]
    by_cases h : i = id <;> simp [h]

-- A failed load may have written only a subset of the requested rows.
-- On cleanup, no such partial write survives and unrelated rows are unchanged.
theorem rollback (before loaded : Nat → Option α) (ids : List Nat)
    (localWrites : ∀ i, i ∉ ids → loaded i = before i) (i : Nat) :
    clear loaded ids i = if i ∈ ids then none else before i := by
  rw [cleared]
  by_cases h : i ∈ ids
  · simp [h]
  · simp [h, localWrites i h]

end Retention
