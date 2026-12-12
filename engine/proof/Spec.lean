module
prelude
public import Trusted.MirSemantics

@[expose] public section
namespace Spec

open Trusted.MirAst Trusted.MirSemantics

def call (excluded duplicate : Bool) : Query :=
  { args := [.bool excluded, .bool duplicate] }

def output (take : Bool) : TerminalOut :=
  .returned ⟨.bool take, ⟨[]⟩⟩

-- A candidate may be skipped exactly when one of the two vetoes applies.
def decision (excluded duplicate take : Bool) : Prop :=
  take = false ↔ excluded = true ∨ duplicate = true

noncomputable def eligibility (program : Program) : Prop :=
  ∀ excluded duplicate : Bool,
    let entry := entryProgForBody program 0
    let q := call excluded duplicate
    ∃ take : Bool, decision excluded duplicate take ∧
      SatisfiesPost entry q (fun out => out = output take) ∧
      (¬ Diverges entry q) ∧ Behavior entry q (output take)

-- Safe Rust accepts all four pairs of booleans. Profile v1 has empty memory.
noncomputable def specs : Specs := ⟨fun _ _ => True, eligibility⟩

end Spec
end
