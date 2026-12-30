import Std

namespace RouteResolution

inductive Status where
  | unknown | disabled | resolved | ambiguous
  deriving DecidableEq, Repr

def uniqueCount : List (Option Int) → Nat
  | [] => 0
  | p :: ps => uniqueCount ps + if p ∈ ps then 0 else 1

theorem uniqueCount_le (ps : List (Option Int)) :
    uniqueCount ps ≤ ps.length := by
  induction ps with
  | nil => simp [uniqueCount]
  | cons p ps ih =>
      by_cases h : p ∈ ps <;> simp [uniqueCount, h] <;> omega

theorem uniqueCount_eq_length_iff (ps : List (Option Int)) :
    uniqueCount ps = ps.length ↔ ps.Nodup := by
  induction ps with
  | nil => simp [uniqueCount]
  | cons p ps ih =>
      have hle := uniqueCount_le ps
      by_cases h : p ∈ ps
      · simp [uniqueCount, h, List.nodup_cons]
        omega
      · simp [uniqueCount, h, List.nodup_cons, ih]

def classify (ps : List (Option Int)) (disabled : Bool) : Status :=
  if ps.isEmpty then
    if disabled then .disabled else .unknown
  else if ps.length > 1 ∧ none ∈ ps then .ambiguous
  else if uniqueCount ps = ps.length then .resolved else .ambiguous

theorem resolved_iff (ps : List (Option Int)) (disabled : Bool) :
    classify ps disabled = .resolved ↔
      ps ≠ [] ∧ ps.Nodup ∧ ¬(ps.length > 1 ∧ none ∈ ps) := by
  by_cases hn : ps = []
  · subst ps
    cases disabled <;> simp [classify]
  · have he : ps.isEmpty = false := List.isEmpty_eq_false_iff.mpr hn
    unfold classify
    simp only [he, Bool.false_eq_true, ite_false]
    by_cases ho : ps.length > 1 ∧ none ∈ ps
    · simp [ho]
    · simp [ho, uniqueCount_eq_length_iff, hn]

theorem ambiguous_iff (ps : List (Option Int)) (disabled : Bool) :
    classify ps disabled = .ambiguous ↔
      ps ≠ [] ∧ ((ps.length > 1 ∧ none ∈ ps) ∨ ¬ps.Nodup) := by
  by_cases hn : ps = []
  · subst ps
    cases disabled <;> simp [classify]
  · have he : ps.isEmpty = false := List.isEmpty_eq_false_iff.mpr hn
    unfold classify
    simp only [he, Bool.false_eq_true, ite_false]
    by_cases ho : ps.length > 1 ∧ none ∈ ps
    · simp [ho, hn]
    · simp [ho, uniqueCount_eq_length_iff, hn]

theorem disabled_iff (ps : List (Option Int)) (disabled : Bool) :
    classify ps disabled = .disabled ↔ ps = [] ∧ disabled = true := by
  by_cases hn : ps = []
  · subst ps
    cases disabled <;> simp [classify]
  · have he : ps.isEmpty = false := List.isEmpty_eq_false_iff.mpr hn
    unfold classify
    simp only [he, Bool.false_eq_true, ite_false, hn, false_and]
    split
    · simp
    · split <;> simp

theorem unknown_iff (ps : List (Option Int)) (disabled : Bool) :
    classify ps disabled = .unknown ↔ ps = [] ∧ disabled = false := by
  by_cases hn : ps = []
  · subst ps
    cases disabled <;> simp [classify]
  · have he : ps.isEmpty = false := List.isEmpty_eq_false_iff.mpr hn
    unfold classify
    simp only [he, Bool.false_eq_true, ite_false, hn, false_and]
    split
    · simp
    · split <;> simp

#print axioms resolved_iff
#print axioms ambiguous_iff
#print axioms disabled_iff
#print axioms unknown_iff

end RouteResolution
