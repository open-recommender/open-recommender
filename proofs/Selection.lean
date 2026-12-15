import Std

/- For an already ordered stream of IDs, the reference drops excluded
   items and suppresses every later occurrence of each admitted ID. -/
namespace Selection
variable {α : Type} [DecidableEq α]

def firsts (skip : α → Bool) : List α → List α
  | [] => []
  | x :: xs => if skip x then firsts skip xs
               else x :: firsts (fun y => skip y || decide (y = x)) xs

theorem membership (x : α) (skip : α → Bool) (xs : List α) :
    x ∈ firsts skip xs ↔ x ∈ xs ∧ skip x = false := by
  induction xs generalizing skip with
  | nil => simp [firsts]
  | cons y ys ih =>
    by_cases h : x = y
    · subst y
      cases e : skip x <;> simp [firsts, e, ih]
    · cases e : skip y <;> simp [firsts, e, ih, h]

theorem unique (skip : α → Bool) (xs : List α) : (firsts skip xs).Nodup := by
  induction xs generalizing skip with
  | nil => simp [firsts]
  | cons x xs ih =>
    cases e : skip x <;> simp [firsts, e, ih, membership]

-- A bounded scan checks the populated output prefix and stops at capacity.
def scan (blocked : α → Bool) (seen : List α) (k : Nat) (xs : List α) : List α :=
  match xs, k with
  | [], _ | _, 0 => []
  | x :: rest, n+1 =>
    if blocked x || decide (x ∈ seen) then scan blocked seen (n+1) rest
    else x :: scan blocked (seen ++ [x]) n rest

theorem scan_prefix (blocked : α → Bool) (seen xs : List α) (k : Nat) :
    scan blocked seen k xs =
      (firsts (fun x => blocked x || decide (x ∈ seen)) xs).take k := by
  induction xs generalizing seen k with
  | nil => simp [scan, firsts]
  | cons x rest ih =>
    cases k with
    | zero => simp [scan]
    | succ k =>
      simp only [scan, firsts]
      split
      · exact ih seen (k+1)
      · simp [ih, Bool.or_assoc]

theorem topK (blocked : α → Bool) (xs : List α) (k : Nat) :
    scan blocked [] k xs = (firsts blocked xs).take k ∧
    (scan blocked [] k xs).Nodup ∧ (scan blocked [] k xs).length ≤ k ∧
    ∀ x ∈ scan blocked [] k xs, x ∈ xs ∧ blocked x = false := by
  have eq : scan blocked [] k xs = (firsts blocked xs).take k := by
    simpa using scan_prefix blocked [] xs k
  rw [eq]
  exact ⟨rfl, (unique blocked xs).take, List.length_take_le _ _,
    fun x h => (membership x blocked xs).mp (List.mem_of_mem_take h)⟩
end Selection
