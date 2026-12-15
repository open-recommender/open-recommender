import Std

namespace Sampling

-- An accepted state is a one-based position in a complete block of users.
-- Both inverse identities are needed: no omitted slots and no duplicate slots.
theorem slots (period users : Nat) (positive : 0 < users) (fits : users ≤ period) :
    let blocks := period / users
    let cutoff := period - period % users
    0 < blocks ∧ cutoff = users * blocks ∧ cutoff ≤ period ∧
    (∀ state, 0 < state → state ≤ cutoff →
      (state - 1) / users < blocks ∧ (state - 1) % users < users ∧
      users * ((state - 1) / users) + (state - 1) % users + 1 = state) ∧
    (∀ block user, block < blocks → user < users →
      let state := users * block + user + 1
      0 < state ∧ state ≤ cutoff ∧
      (state - 1) / users = block ∧ (state - 1) % users = user) := by
  have split := Nat.div_add_mod period users
  have cut : period - period % users = users * (period / users) := by omega
  refine ⟨Nat.div_pos fits positive, cut, Nat.sub_le _ _, ?_, ?_⟩
  · intro state lo hi
    refine ⟨?_, Nat.mod_lt _ positive, ?_⟩
    · apply (Nat.div_lt_iff_lt_mul positive).mpr
      rw [Nat.mul_comm]
      omega
    · rw [Nat.div_add_mod]
      omega
  · intro block user hb hu
    have bound := Nat.mul_le_mul_left users hb
    rw [Nat.mul_succ] at bound
    refine ⟨Nat.succ_pos _, ?_, ?_, ?_⟩
    · omega
    · simp [Nat.mul_add_div positive, Nat.div_eq_of_lt hu]
    · simp [Nat.mod_eq_of_lt hu]

end Sampling
