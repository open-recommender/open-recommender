import Std

namespace Sparse
variable {α β : Type}

-- For any one item, a missing contribution leaves the accumulator unchanged.
-- No associativity or real-arithmetic approximation is assumed.
def dense (step : α → β → α) (a : α) : List (Option β) → α
  | [] => a
  | none :: rest => dense step a rest
  | some b :: rest => dense step (step a b) rest

def sparse (zero : α) (step : α → β → α) (a : Option α) :
    List (Option β) → Option α
  | [] => a
  | none :: rest => sparse zero step a rest
  | some b :: rest => sparse zero step (some (step (a.getD zero) b)) rest

theorem scores (zero : α) (step : α → β → α) (a : Option α) (events : List (Option β)) :
    (sparse zero step a events).getD zero = dense step (a.getD zero) events := by
  induction events generalizing a with
  | nil => rfl
  | cons b rest ih => cases b <;> simp [sparse, dense, ih]

-- Merge in score and tie order after exclusions. Only untouched items
-- may be truncated before merging. A touched item can appear anywhere.
def merge (before : α → α → Bool) (xs ys : List α) : List α :=
  match xs, ys with
  | [], _ => ys
  | _, [] => xs
  | a :: as, b :: bs =>
    if before a b then a :: merge before as (b :: bs)
    else b :: merge before (a :: as) bs
termination_by xs.length + ys.length

theorem truncate (before : α → α → Bool) (k budget : Nat) (h : k ≤ budget)
    (touched untouched : List α) :
    (merge before touched (untouched.take budget)).take k =
    (merge before touched untouched).take k := by
  induction k generalizing touched untouched budget with
  | zero => simp
  | succ k ih =>
    cases budget with
    | zero => omega
    | succ b =>
      cases touched with
      | nil => simp [merge, List.take_take, Nat.min_eq_left h]
      | cons x xs =>
        cases untouched with
        | nil => simp
        | cons y ys =>
          simp only [List.take_succ_cons, merge]
          split
          · rw [List.take_succ_cons, List.take_succ_cons, ← List.take_succ_cons]
            exact congrArg (List.cons x) (ih (b+1) (by omega) xs (y :: ys))
          · rw [List.take_succ_cons, List.take_succ_cons]
            exact congrArg (List.cons y) (ih b (by omega) (x :: xs) ys)
end Sparse

-- The score map has unique keys. The prior order is a permutation of catalog IDs.
-- These are the only uniqueness assumptions needed before partial sorting.
theorem Sparse.candidates (keys priors : List Nat) (blocked : Nat → Bool) (limit : Nat)
    (hk : keys.Nodup) (hp : priors.Nodup) :
    let seen := keys.filter fun i => !blocked i
    let rest := (priors.filter fun i => !blocked i && !(keys.contains i)).take limit
    (seen ++ rest).Nodup ∧ ∀ i ∈ seen ++ rest, blocked i = false := by
  intro seen rest
  have untouched : ∀ i ∈ rest, blocked i = false ∧ i ∉ keys := by
    intro i hi
    have h := (List.mem_filter.mp (List.mem_of_mem_take hi)).2
    simpa using h
  constructor
  · apply List.nodup_append.mpr
    refine ⟨List.filter_sublist.nodup hk,
      (List.take_sublist _ _).nodup (List.filter_sublist.nodup hp), ?_⟩
    intro a ha b hb eq
    subst b
    exact (untouched a hb).2 (List.mem_filter.mp ha).1
  · intro i hi
    rcases List.mem_append.mp hi with h | h
    · simpa using (List.mem_filter.mp h).2
    · exact (untouched i h).1

namespace Sparse

def fits (remaining : Nat) : List Nat → Bool
  | [] => decide (0 < remaining)
  | width :: widths => if width ≥ remaining then false else fits (remaining - width) widths

theorem budget (remaining : Nat) (widths : List Nat) :
    fits remaining widths = true ↔ widths.sum < remaining := by
  induction widths generalizing remaining with
  | nil => simp [fits]
  | cons w ws ih =>
    by_cases h : w ≥ remaining
    · simp [fits, h]
      omega
    · simp [fits, h, ih]
      omega

end Sparse
