module
prelude
public import Trusted.MirSemantics

@[expose] public section
namespace Spec

open Trusted.MirAst Trusted.MirSemantics

def call (singleton zero finiteNegative : Bool) : Query :=
  { args := [.bool singleton, .bool zero, .bool finiteNegative] }

def output (accept : Bool) : TerminalOut :=
  .returned ⟨.bool accept, ⟨[]⟩⟩

-- log(1) is zero. A strict fraction has a finite negative logarithm.
-- Even inconsistent classifications must fail closed.
def decision (singleton zero finiteNegative accept : Bool) : Prop :=
  accept = true ↔
    (singleton = true ∧ zero = true ∧ finiteNegative = false) ∨
    (singleton = false ∧ zero = false ∧ finiteNegative = true)

noncomputable def prior (program : Program) : Prop :=
  ∀ singleton zero finiteNegative : Bool,
    let entry := entryProgForBody program 0
    let q := call singleton zero finiteNegative
    ∃ accept : Bool, decision singleton zero finiteNegative accept ∧
      SatisfiesPost entry q (fun out => out = output accept) ∧
      (¬ Diverges entry q) ∧ Behavior entry q (output accept)

-- Total over all eight boolean triples, including impossible classifications.
noncomputable def specs : Specs := ⟨fun _ _ => True, prior⟩

end Spec
end
