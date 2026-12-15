import Std

namespace Training

-- Each indexed occurrence keeps only the following events of that user.
def windows (src width : Nat) : List Nat → List (List Nat)
  | [] => []
  | x :: xs => if x = src then xs.take width :: windows src width xs
               else windows src width xs

def hits (dst offset : Nat) (row : List Nat) := row[offset]? == some dst

-- The independent reference aligns a history with itself shifted by d+1.
def pairs (d : Nat) (xs : List Nat) := xs.zip (xs.drop (d + 1))

theorem shifted (x src dst d : Nat) (xs : List Nat) :
    (pairs d (x :: xs)).count (src, dst) =
    (pairs d xs).count (src, dst) +
      if x = src ∧ xs[d]? = some dst then 1 else 0 := by
  unfold pairs
  rw [List.drop_succ_cons, ← List.head?_drop, ← List.drop_drop (i := 1) (j := d)]
  cases xs.drop d with
  | nil => simp
  | cons y ys => simp [List.count_cons, Prod.mk.injEq]

theorem single (src dst width d : Nat) (xs : List Nat) :
    (windows src width xs).length = xs.count src ∧
    (windows src width xs).countP (hits dst d) =
      if d < width then (pairs d xs).count (src, dst) else 0 := by
  induction xs with
  | nil => simp [windows, pairs]
  | cons x xs ih =>
    rw [shifted, List.count_cons]
    by_cases h : x = src <;> by_cases w : d < width <;>
      simp [windows, List.countP_cons, ih.1, ih.2, h, w, hits, List.getElem?_take] <;> omega

theorem counts (src dst width d : Nat) (users : List (List Nat)) :
    let index := users.flatMap (windows src width)
    index.length = users.flatten.count src ∧
    index.countP (hits dst d) =
      if d < width then (users.flatMap (pairs d)).count (src, dst) else 0 := by
  induction users with
  | nil => simp
  | cons xs rest ih =>
    have one := single src dst width d xs
    by_cases w : d < width <;>
      simp [List.count_append, List.countP_append, ih.1, ih.2, one.1, one.2, w]
end Training
