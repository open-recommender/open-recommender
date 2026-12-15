import Std

-- V1 byte framing. Priors and evidence are raw IEEE-754 bit patterns.
namespace Snapshot
abbrev Byte := Fin 256
abbrev Bytes := List Byte
abbrev Parser (α : Type) := Bytes → Option (α × Bytes)

def byte (n : Nat) : Byte := ⟨n % 256, Nat.mod_lt n (by decide)⟩
def word (n : Nat) : Bytes :=
  [byte n, byte (n / 256), byte (n / 65536), byte (n / 16777216)]

def readWord : Parser Nat
  | a :: b :: c :: d :: rest =>
    some (a.val + 256 * b.val + 65536 * c.val + 16777216 * d.val, rest)
  | _ => none

theorem word_ok (n : Nat) (h : n < 4294967296) (tail : Bytes) :
    readWord (word n ++ tail) = some (n, tail) := by
  simp [readWord, word, byte]
  omega

def many {α : Type} (read : Parser α) : Nat → Parser (List α)
  | 0, data => some ([], data)
  | k+1, data => do
    let (a, rest) ← read data
    let (xs, tail) ← many read k rest
    return (a :: xs, tail)

theorem many_ok {α : Type} (put : α → Bytes) (read : Parser α) (xs : List α)
    (h : ∀ x ∈ xs, ∀ t, read (put x ++ t) = some (x, t)) (tail : Bytes) :
    many read xs.length (xs.flatMap put ++ tail) = some (xs, tail) := by
  induction xs with
  | nil => rfl
  | cons x xs ih =>
    simp [List.length_cons, List.flatMap_cons, List.append_assoc, many,
      h x (by simp), ih (fun a ha => h a (by simp [ha]))]

abbrev Edge := Nat × Nat
def edge (e : Edge) := word e.1 ++ word e.2
def readEdge : Parser Edge := fun input => do
  let (i, rest) ← readWord input
  let (score, tail) ← readWord rest
  return ((i, score), tail)

structure Row where
  id : Bytes
  prior : Nat
  edges : List Edge

def fits (r : Row) : Prop :=
  r.id.length < 256 ∧ r.prior < 4294967296 ∧ r.edges.length < 4294967296 ∧
    ∀ e ∈ r.edges, e.1 < 4294967296 ∧ e.2 < 4294967296

def row (r : Row) : Bytes :=
  byte r.id.length :: (r.id ++ word r.prior ++ word r.edges.length ++ r.edges.flatMap edge)

def readRow : Parser Row
  | [] => none
  | n :: data => do
    let (prior, rest) ← readWord (data.drop n.val)
    let (count, edges) ← readWord rest
    let (values, tail) ← many readEdge count edges
    return (⟨data.take n.val, prior, values⟩, tail)

theorem row_ok (r : Row) (h : fits r) (tail : Bytes) :
    readRow (row r ++ tail) = some (r, tail) := by
  obtain ⟨id, prior, size, valid⟩ := h
  have edges := many_ok edge readEdge r.edges (by
    intro e he t
    obtain ⟨i, score⟩ := valid e he
    simp [edge, readEdge, List.append_assoc, word_ok _ i, word_ok _ score]) tail
  simp [row, readRow, byte, Nat.mod_eq_of_lt id, List.append_assoc,
    word_ok _ prior, word_ok _ size, edges]

def payload (profile : Byte) (rows : List Row) : Bytes :=
  [80, 67, 84, 77, 1, profile] ++ word rows.length ++ rows.flatMap row

def parse : Bytes → Option (Byte × List Row)
  | 80 :: 67 :: 84 :: 77 :: 1 :: tag :: data => do
    let (size, rest) ← readWord data
    let (rows, tail) ← many readRow size rest
    if tail.isEmpty then some (tag, rows) else none
  | _ => none

def restore (digest : Bytes → Bytes) (data : Bytes) :=
  let n := data.length - 32
  if data.drop n = digest (data.take n) then parse (data.take n) else none

theorem roundTrip (tag : Byte) (rows : List Row) (digest : Bytes → Bytes)
    (length32 : ∀ b, (digest b).length = 32)
    (size : rows.length < 4294967296) (valid : ∀ r ∈ rows, fits r) :
    let b := payload tag rows
    restore digest (b ++ digest b) = some (tag, rows) := by
  have body := many_ok row readRow rows (fun r h => row_ok r (valid r h)) []
  rw [List.append_nil] at body
  simp only [restore, List.length_append, length32, Nat.add_sub_cancel, List.take_left,
    List.drop_left, if_true]
  simp [payload, parse, word_ok _ size, body]
end Snapshot
