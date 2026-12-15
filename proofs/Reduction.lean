import Std

namespace Reduction

-- For a recursive sum, each child is smaller and their slices partition the input.
theorem split (xs : List α) (large : xs.length > 128) :
    let boundary := xs.length / 2 / 8 * 8
    boundary % 8 = 0 ∧ (xs.take boundary).length < xs.length ∧
    (xs.drop boundary).length < xs.length ∧
    xs.take boundary ++ xs.drop boundary = xs := by
  dsimp only
  simp only [List.length_take, List.length_drop, List.take_append_drop]
  exact ⟨by omega, by omega, by omega, trivial⟩

-- Every index in a complete chunk has a unique iteration and lane.
-- The leftover slice has fewer than eight elements and no overlap.
theorem lanes (n i : Nat) (valid : i < n) :
    let stop := n / 8 * 8
    (i < stop ∧ i / 8 < n / 8 ∧ i % 8 < 8 ∧ i / 8 * 8 + i % 8 = i ∧
      ∀ block lane, lane < 8 → block * 8 + lane = i → block = i / 8 ∧ lane = i % 8) ∨
    (stop ≤ i ∧ i - stop < 8 ∧ stop + (i - stop) = i) := by
  dsimp only
  by_cases h : i < n / 8 * 8
  · left
    refine ⟨h, by omega, by omega, by omega, ?_⟩
    intro block lane hl eq
    omega
  · right
    omega

end Reduction
