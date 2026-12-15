module
prelude
public import Expected
import Anneal.MirWp

namespace Proof
open Trusted.MirAst Trusted.MirSemantics Anneal.MirWp

def accepts (s z n : Bool) : Bool := (s == z) && (s != n)

theorem execution (s z n : Bool) :
    execProg (entryProgForBody Captured.program 0) 24 (Spec.call s z n)
      (fun out => out = Spec.output (accepts s z n)) := by
  cases s <;> cases z <;> cases n <;> rfl

theorem total : Spec.prior Captured.program := by
  intro s z n
  have ⟨post, terminates, out, returned, result⟩ :=
    wellFormed_and_spec_of_wp (entryProgForBody Captured.program 0)
      (Spec.call s z n) 24 (fun out => out = Spec.output (accepts s z n))
      (wpProg_of_execProg (execution s z n))
  refine ⟨accepts s z n, ?_, post, terminates, result ▸ returned⟩
  unfold Spec.decision
  cases s <;> cases z <;> cases n <;> decide

theorem inputs (args : List Val) (valid : checkArgsMatch args [.bool, .bool, .bool] = true) :
    WellFormed (entryProgForBody Captured.program 0) { args := args } := by
  have ⟨a, tail, aEq, aOk, tailOk⟩ := checkArgsMatch_cons_iff.mp valid
  have ⟨b, rest, bEq, bOk, restOk⟩ := checkArgsMatch_cons_iff.mp tailOk
  have ⟨c, last, cEq, cOk, lastOk⟩ := checkArgsMatch_cons_iff.mp restOk
  have ⟨s, first⟩ := checkVal_bool_iff.mp aOk
  have ⟨z, second⟩ := checkVal_bool_iff.mp bOk
  have ⟨n, third⟩ := checkVal_bool_iff.mp cOk
  have empty := checkArgsMatch_nil_iff.mp lastOk
  rw [aEq, bEq, cEq, empty, first, second, third]
  have ⟨_, _, post, _⟩ := total s z n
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
