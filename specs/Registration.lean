import Std

-- A reservation can be consumed exactly once. Recovery after ownership
-- rejection, storage rollback or restart cannot turn it into a session.
def registerStep (state op : Nat) : Nat :=
  if state = 1 ∧ op = 0 then 2
  else if state = 1 ∧ op = 3 then 0
  else state

theorem consumedStaysConsumed (state : Nat) (actions : List Nat) (h : state ≠ 1) :
    actions.foldl registerStep state = state := by
  induction actions with
  | nil => rfl
  | cons op tail ih =>
    simp only [List.foldl_cons]
    have unchanged : registerStep state op = state := by simp [registerStep, h]
    rw [unchanged, ih]

theorem failedRegistrationPreservesRecord (state op : Nat) (h : op ≠ 0) (k : op ≠ 3) :
    registerStep state op = state := by
  simp [registerStep, h, k]

theorem ownershipRequired (state op : Nat) (before : state ≠ 2)
    (after : registerStep state op = 2) : state = 1 ∧ op = 0 := by
  unfold registerStep at after
  split at after
  · assumption
  · split at after <;> omega
