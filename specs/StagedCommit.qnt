module StagedCommit {
  import Exploration.* from "./Exploration"

  type Phase = Reviewing | Confirming | Rechecked | IndexLocked | RefPrepared | RefUpdated | Consumed
  type Checkout = ExactCheckout | Restaged | OtherBranch | AdvancedHead | SpecialOperation
  type State = {
    phase: Phase, checkout: Checkout, reviewOpen: bool, exactRequest: bool,
    writes: int, unsafeWrite: bool, result: str
  }

  pure val initial: State = {
    phase: Reviewing, checkout: ExactCheckout, reviewOpen: true,
    exactRequest: false, writes: 0, unsafeWrite: false, result: "none"
  }

  pure def finish(state: State, outcome: str): State =
    { ...state, phase: Consumed, result: outcome }

  pure val inputs = Set("confirm", "otherSession", "otherReview", "otherRequest", "otherMessage")
  pure val changes = Set("restage", "switchBranch", "advanceHead", "startMerge")

  pure def step(state: State, operation: str, fault: str): State = {
    if (operation == "preview")
      if (state.checkout == ExactCheckout) { ...state, phase: Confirming, result: "previewed" }
      else finish(state, "failed")
    else if (operation == "cancel")
      { ...state, reviewOpen: false, result: "cancelled" }
    else if (operation == "restage")
      { ...state, checkout: if (state.phase == IndexLocked) state.checkout else Restaged, result: "none" }
    else if (operation == "switchBranch")
      { ...state, checkout: OtherBranch, result: "none" }
    else if (operation == "advanceHead")
      { ...state, checkout: AdvancedHead, result: "none" }
    else if (operation == "startMerge")
      { ...state, checkout: SpecialOperation, result: "none" }
    else if (inputs.contains(operation)) {
      val exact = operation == "confirm" and state.phase == Confirming and state.reviewOpen
      if (not(exact) and fault != "wrongRequest") { ...state, result: "failed" }
      else if (state.checkout == ExactCheckout)
        { ...state, phase: Rechecked, exactRequest: exact, result: "none" }
      else finish(state, "failed")
    }
    else if (operation == "lockIndex")
      if (state.checkout == Restaged and fault != "uncheckedIndex") finish(state, "failed")
      else { ...state, phase: IndexLocked }
    else if (Set("prepare", "wrongCandidate").contains(operation)) {
      val safe = state.exactRequest and state.checkout == ExactCheckout and operation == "prepare"
      if ((state.checkout == ExactCheckout or
          (fault == "uncheckedIndex" and state.checkout == Restaged) or fault == "uncheckedRef")
          and (operation == "prepare" or fault == "uncheckedCandidate"))
        { ...state, phase: RefPrepared, unsafeWrite: not(safe) }
      else finish(state, "failed")
    }
    else if (operation == "updateRef")
      { ...state, phase: RefUpdated, writes: state.writes + 1 }
    else if (operation == "gitDenied")
      finish(state, if (fault == "assumedSuccess") "committed" else "failed")
    else if (operation == "gitReturned" or operation == "gitReplyLost")
      finish(state, "committed")
    else if (operation == "cannotReadRef" or operation == "replyLostBeforeUpdate")
      finish(state, "unknown")
    else if (operation == "restart")
      { ...state, reviewOpen: false, result: "none" }
    else if (operation == "retry")
      if (fault == "replay" and state.writes > 0)
        finish({ ...state, writes: state.writes + 1 }, "committed")
      else finish(state, "failed")
    else state
  }

  pure def operations(state: State): Set[str] = match state.phase {
    | Reviewing => Set("preview", "confirm").union(changes)
    | Confirming => inputs.union(changes).union(if (state.reviewOpen) Set("cancel") else Set())
    | Rechecked => changes.union(Set("lockIndex", "gitDenied", "replyLostBeforeUpdate"))
    | IndexLocked => changes.union(Set("prepare", "wrongCandidate", "gitDenied", "replyLostBeforeUpdate"))
    | RefPrepared => Set("updateRef", "gitDenied", "replyLostBeforeUpdate")
    | RefUpdated => Set("gitReturned", "gitReplyLost", "cannotReadRef")
    | Consumed => Set("retry", "restart")
  }

  pure def violations(state: State): Set[str] =
    (if (state.writes > 0 and state.unsafeWrite) Set("OnlyConfirmedSnapshot") else Set())
    .union(if (state.writes > 1) Set("NoDoubleCommit") else Set())
    .union(if (state.result == "committed" and state.writes == 0) Set("SuccessRequiresRefUpdate") else Set())

  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), state => operations(state).map(operation => step(state, operation, fault)),
      violations, explorationLimit)

  pure def operationSteps(operation: str): List[str] =
    if (operation == "commit") List("confirm", "lockIndex", "prepare", "updateRef", "gitReturned")
    else if (operation == "lostAfterApply") List("confirm", "lockIndex", "prepare", "updateRef", "gitReplyLost")
    else if (operation == "unreadableAfterApply") List("confirm", "lockIndex", "prepare", "updateRef", "cannotReadRef")
    else if (operation == "lostBeforeApply") List("confirm", "replyLostBeforeUpdate")
    else if (operation == "denied") List("confirm", "lockIndex", "wrongCandidate")
    else if (operation == "restageDuringCommit") List("confirm", "restage", "lockIndex")
    else if (operation == "switchDuringCommit") List("confirm", "switchBranch", "lockIndex", "prepare")
    else if (operation == "advanceDuringCommit") List("confirm", "advanceHead", "lockIndex", "prepare")
    else List(operation)

  pure def runOperation(state: State, operation: str): State =
    operationSteps(operation).foldl({ ...state, result: "none" }, (previous, operation) =>
      if (previous.result == "failed") previous
      else if (previous.phase == Consumed and not(Set("retry", "restart").contains(operation))) previous
      else if (operations(previous).contains(operation)) step(previous, operation, "none")
      else finish(previous, "invalid"))

  pure def trace(actions: List[str]): List[List[str]] =
    actions.foldl({ state: initial, observations: List() }, (history, operation) => {
      val state = runOperation(history.state, operation)
      val observation = List(operation, state.result, if (state.writes == 0) "unchanged" else "updated")
      { state: state, observations: history.observations.append(observation) }
    }).observations

  pure val replayCases = List(
    List("preview", "commit", "retry"),
    List("restage", "preview"),
    List("preview", "restage", "commit", "retry"),
    List("preview", "switchBranch", "commit"),
    List("preview", "advanceHead", "commit"),
    List("preview", "otherSession"),
    List("preview", "otherReview"),
    List("preview", "otherRequest", "commit", "retry"),
    List("preview", "otherMessage"),
    List("preview", "cancel", "commit"),
    List("preview", "restageDuringCommit"),
    List("preview", "switchDuringCommit"),
    List("preview", "advanceDuringCommit"),
    List("preview", "denied", "retry"),
    List("preview", "lostBeforeApply", "retry"),
    List("preview", "lostAfterApply", "retry"),
    List("preview", "unreadableAfterApply", "restart", "retry")
  ).foldl(List(), (cases, operations) => cases.append(trace(operations)))

  pure def reachableOutcomes(states: Set[State]): bool = and {
    states.exists(state => state.result == "committed"),
    states.exists(state => state.result == "unknown" and state.writes == 1),
    states.exists(state => state.result == "unknown" and state.writes == 0),
    states.exists(state => state.result == "failed" and state.writes == 1)
  }

  run completeTest = {
    val normal = check("none")
    and {
      normal.failures == Set(),
      normal.frontier == Set(),
      reachableOutcomes(normal.seen),
      check("wrongRequest").failures.contains("OnlyConfirmedSnapshot"),
      check("uncheckedIndex").failures.contains("OnlyConfirmedSnapshot"),
      check("uncheckedRef").failures.contains("OnlyConfirmedSnapshot"),
      check("uncheckedCandidate").failures.contains("OnlyConfirmedSnapshot"),
      check("replay").failures.contains("NoDoubleCommit"),
      check("assumedSuccess").failures.contains("SuccessRequiresRefUpdate")
    }
  }
}
