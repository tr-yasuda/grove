module CherryPick {
  import Exploration.* from "./Exploration"

  type Phase = Unconfirmed | Preview | Accepted | Provisioned | Running | Applied | Conflict | Stopped | Interrupted
  type State = {
    phase: Phase, currentBase: int, shownBase: int, approved: bool,
    fresh: bool, checked: bool, preserved: bool, performed: int
  }

  pure val initial: State = {
    phase: Unconfirmed, currentBase: 0, shownBase: 0, approved: false,
    fresh: false, checked: false, preserved: false, performed: 0
  }

  pure def transitions(state: State, fault: str): Set[State] = match state.phase {
    | Unconfirmed => Set(state.with("phase", Preview).with("shownBase", state.currentBase))
    | Preview => Set(
        state.with("phase", Unconfirmed),
        state.with("currentBase", 1 - state.currentBase)
      ).union(
        if (state.currentBase == state.shownBase or fault == "stale")
          Set(state.with("phase", Accepted).with("approved", true)
            .with("checked", state.currentBase == state.shownBase))
        else Set()
      ).union(
        if (fault == "unapproved") Set(state.with("phase", Accepted).with("checked", true)) else Set()
      )
    | Accepted => Set(
        state.with("phase", Interrupted),
        state.with("phase", Provisioned).with("fresh", true)
      )
    | Provisioned => Set(
        state.with("phase", Interrupted).with("preserved", true),
        state.with("fresh", false)
      ).union(
        if (state.fresh or fault == "replaced")
          Set(state.with("phase", Running).with("performed", state.performed + 1))
        else Set(state.with("phase", Stopped).with("preserved", true))
      )
    | Running => Set(
        state.with("phase", Applied).with("preserved", true),
        state.with("phase", Conflict).with("preserved", fault != "discard"),
        state.with("phase", Stopped).with("preserved", true),
        state.with("phase", Interrupted).with("preserved", true)
      )
    | Interrupted => if (fault == "replay" and state.performed > 0)
        Set(state.with("phase", Running).with("performed", state.performed + 1))
      else Set(state)
    | _ => Set(state)
  }

  pure def violations(state: State): Set[str] =
    (if (state.performed > 0 and not(state.approved and state.checked))
      Set("OnlyApprovedPreview") else Set()).union(
    if (state.performed > 0 and not(state.fresh))
      Set("FreshOwnedWorktree") else Set()).union(
    if (state.performed > 1) Set("NoReplay") else Set()).union(
    if (state.phase == Conflict and not(state.preserved)) Set("ConflictPreserved") else Set())

  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), state => transitions(state, fault), violations, explorationLimit)

  pure val reachable = check("").seen
  pure val outcomes = reachable.map(state => state.phase)
  pure val replay = [
    reachable.exists(state => state.phase == Applied and state.performed == 1),
    reachable.exists(state => state.phase == Conflict and state.preserved),
    reachable.exists(state => state.phase == Interrupted and state.performed > 1),
    transitions(initial.with("phase", Preview).with("currentBase", 1), "")
      .exists(state => state.phase == Accepted)
  ]
  run completeTest = and {
    check("").failures == Set(),
    check("").frontier == Set(),
    Set(Applied, Conflict, Stopped, Interrupted).subseteq(outcomes),
    check("stale").failures == Set("OnlyApprovedPreview"),
    check("unapproved").failures == Set("OnlyApprovedPreview"),
    check("replaced").failures == Set("FreshOwnedWorktree"),
    check("replay").failures == Set("NoReplay"),
    check("discard").failures == Set("ConflictPreserved")
  }
}
