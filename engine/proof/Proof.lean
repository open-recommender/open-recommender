module
prelude
public import Expected
import Anneal.MirWp

namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

-- All four input pairs must terminate with the exact captured return value.
theorem execution (excluded duplicate : Bool) :
    execProg (entryProgForBody Captured.program 0) 16 (Spec.call excluded duplicate)
      (fun out => out = Spec.output (!(excluded || duplicate))) := by
  cases excluded <;> cases duplicate <;> rfl

theorem total : Spec.eligibility Captured.program := by
  intro excluded duplicate
  have ⟨post, terminates, out, returned, result⟩ :=
    wellFormed_and_spec_of_wp (entryProgForBody Captured.program 0)
      (Spec.call excluded duplicate) 16
      (fun out => out = Spec.output (!(excluded || duplicate)))
      (wpProg_of_execProg (execution excluded duplicate))
  refine ⟨!(excluded || duplicate), ?_, post, terminates, result ▸ returned⟩
  unfold Spec.decision
  cases excluded <;> cases duplicate <;> decide

theorem inputs (args : List Val) (valid : checkArgsMatch args [.bool, .bool] = true) :
    WellFormed (entryProgForBody Captured.program 0) { args := args } := by
  have ⟨first, tail, argEq, firstOk, tailOk⟩ := checkArgsMatch_cons_iff.mp valid
  have ⟨second, rest, tailEq, secondOk, restOk⟩ := checkArgsMatch_cons_iff.mp tailOk
  have ⟨excluded, firstEq⟩ := checkVal_bool_iff.mp firstOk
  have ⟨duplicate, secondEq⟩ := checkVal_bool_iff.mp secondOk
  have restEq := checkArgsMatch_nil_iff.mp restOk
  rw [argEq, tailEq, restEq, firstEq, secondEq]
  have ⟨_, _, post, _⟩ := total excluded duplicate
  exact post.1

public theorem verify : Expected.claim := by
  refine ⟨rfl, rfl, rfl, rfl, rfl, rfl, ?_, total⟩
  intro id body found
  cases id with
  | zero =>
      have same : Captured.program.bodies[0] = body := Option.some.inj found
      subst body
      refine ⟨found, rfl, ?_⟩
      intro args valid _
      exact inputs args valid
  | succ id => cases found

end Proof
