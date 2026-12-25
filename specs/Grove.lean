import Std

/-!
セッションの状態遷移。状態は ready, running, waiting, completed, failed,
interrupted の順に 0..5。操作は start, ask, answer, complete, fail,
cancel, restart, invalidReply の順に 0..7。無効な操作では状態を保持する。
承認キーの検査は呼び出し側が行い、期限切れなら invalidReply を渡す。
-/

def nextState (s a : Nat) : Nat :=
  if a = 0 ∧ (s = 0 ∨ s = 3 ∨ s = 4 ∨ s = 5) then 1
  else if a = 1 ∧ s = 1 then 2
  else if a = 2 ∧ s = 2 then 1
  else if a = 3 ∧ (s = 1 ∨ s = 2) then 3
  else if a = 4 ∧ (s = 1 ∨ s = 2) then 4
  else if (a = 5 ∨ a = 6) ∧ (s = 1 ∨ s = 2) then 5
  else s

theorem closedState (s a : Nat) (hs : s < 6) : nextState s a < 6 := by
  unfold nextState
  repeat' split
  all_goals omega

-- 操作列の長さには上限を置かない。
theorem closedTrace (s : Nat) (actions : List Nat) (hs : s < 6) :
    actions.foldl nextState s < 6 := by
  induction actions generalizing s with
  | nil => exact hs
  | cons a tail ih => exact ih (nextState s a) (closedState s a hs)

theorem restartActive (s : Nat) (h : s = 1 ∨ s = 2) :
    nextState s 6 = 5 := by
  rcases h with rfl | rfl <;> rfl

theorem restartInactive (s : Nat) (h : ¬ (s = 1 ∨ s = 2)) :
    nextState s 6 = s := by
  simp [nextState, h]

theorem restartIdempotent (s : Nat) :
    nextState (nextState s 6) 6 = nextState s 6 := by
  by_cases h : s = 1 ∨ s = 2
  · rw [restartActive s h]
    rfl
  · rw [restartInactive s h, restartInactive s h]

theorem noDuplicateStart (s : Nat) (h : s = 1 ∨ s = 2) :
    nextState s 0 = s := by
  rcases h with rfl | rfl <;> rfl

theorem staleReply (s : Nat) : nextState s 7 = s := by
  simp [nextState]

theorem successfulAnswer : nextState 2 2 = 1 := by rfl

theorem answerOnlyWhenWaiting (s : Nat) (h : s ≠ 2) :
    nextState s 2 = s := by
  simp [nextState, h]

-- 非実行状態から抜けるには明示的な開始操作が必要。
theorem noImplicitRetry (s a : Nat) (h : ¬ (s = 1 ∨ s = 2)) (ha : a ≠ 0) :
    nextState s a = s := by
  unfold nextState
  repeat' split
  all_goals omega
