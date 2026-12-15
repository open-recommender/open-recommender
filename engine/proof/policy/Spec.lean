module
prelude
public import Trusted.MirSemantics

@[expose] public section
namespace Spec

open Trusted.MirAst Trusted.MirSemantics

def call (pctm complete unfiltered : Bool) : Query :=
  { args := [.bool pctm, .bool complete, .bool unfiltered] }

def output (accept : Bool) : TerminalOut :=
  .returned ⟨.bool accept, ⟨[]⟩⟩

-- Legacy training may prune rows. PCTM must retain every observed edge.
def decision (pctm complete unfiltered accept : Bool) : Prop :=
  accept = false ↔ pctm = true ∧ (complete = false ∨ unfiltered = false)

noncomputable def policy (program : Program) : Prop :=
  ∀ pctm complete unfiltered : Bool,
    let entry := entryProgForBody program 0
    let q := call pctm complete unfiltered
    ∃ accept : Bool, decision pctm complete unfiltered accept ∧
      SatisfiesPost entry q (fun out => out = output accept) ∧
      (¬ Diverges entry q) ∧ Behavior entry q (output accept)

-- Total over all eight boolean triples.
noncomputable def specs : Specs := ⟨fun _ _ => True, policy⟩

end Spec
end
