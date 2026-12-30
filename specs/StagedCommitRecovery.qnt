module StagedCommitRecovery {
  import Exploration.* from "./Exploration"

  type Phase = Idle | Admitted | Recorded | Running | RefUpdated
  type State = {
    phase: Phase, issued: int, approved: int, attempt: int,
    receipt: int, receiptResult: str, unacknowledged: int, writes: List[int],
    invalidAck: bool, unrecordedRun: bool, previewWhilePending: bool,
    reply: str
  }

  pure val initial: State = {
    phase: Idle, issued: 0, approved: 0, attempt: 0,
    receipt: 0, receiptResult: "none", unacknowledged: 0, writes: List(),
    invalidAck: false, unrecordedRun: false, previewWhilePending: false,
    reply: "none"
  }

  pure def settle(state: State, stored: str, response: str): State =
    { ...state, phase: Idle, attempt: 0, receiptResult: stored, reply: response }

  pure def acknowledge(state: State, request: int, mode: str, fault: str): State = {
    val resultKnown = mode == "history" or Set("committed", "failed").contains(state.receiptResult)
    val eligible = state.phase == Idle and resultKnown
    val matches = request == state.receipt
    if (state.receipt != 0 and
        (state.phase == Idle or fault == "activeAck") and
        (resultKnown or fault == "unknownAck") and (matches or fault == "foreignAck"))
      { ...state, receipt: 0, receiptResult: "none",
        unacknowledged: if (eligible and matches) 0 else state.unacknowledged,
        invalidAck: not(eligible and matches), reply: "acknowledged" }
    else { ...state, reply: "rejected" }
  }

  pure def step(state: State, operation: str, fault: str): State = {
    if (operation == "preview")
      if (state.receipt != 0 and fault != "ignoreRecovery") { ...state, reply: "blocked" }
      else if (state.issued == 2) { ...state, reply: "rejected" }
      else { ...state, issued: state.issued + 1, approved: state.issued + 1,
        previewWhilePending: state.receipt != 0, reply: "previewed" }
    else if (operation == "confirm" or operation == "retry")
      if (state.receipt != 0) { ...state, reply: "blocked" }
      else if (state.approved == 0 or operation == "retry") { ...state, reply: "failed" }
      else { ...state, phase: Admitted, attempt: state.approved, approved: 0, reply: "none" }
    else if (operation == "record")
      { ...state, phase: Recorded, receipt: state.attempt, unacknowledged: state.attempt }
    else if (operation == "reserveFailed")
      settle(state, "none", "failed")
    else if (operation == "launch")
      if (state.receipt == state.attempt or fault == "earlyLaunch")
        { ...state, phase: Running, unrecordedRun: state.receipt != state.attempt }
      else settle(state, "none", "failed")
    else if (operation == "apply")
      { ...state, phase: RefUpdated, writes: state.writes.append(state.attempt) }
    else if (operation == "knownResult")
      if (state.phase == RefUpdated) settle(state, "committed", "committed")
      else settle(state, "failed", "failed")
    else if (operation == "unknownResult")
      settle(state, "unknown", "unknown")
    else if (operation == "finishRecordFailed")
      settle(state, "none", "unknown")
    else if (operation == "restart")
      { ...state, phase: Idle, approved: 0, attempt: 0,
        receipt: if (fault == "forgetReceipt") 0 else state.receipt,
        reply: "none" }
    else if (operation == "ackResult")
      acknowledge(state, state.receipt, "result", fault)
    else if (operation == "ackHistory")
      acknowledge(state, state.receipt, "history", fault)
    else if (operation == "ackFirst")
      acknowledge(state, 1, "history", fault)
    else if (operation == "ackWrong")
      acknowledge(state, 3, "history", fault)
    else { ...state, reply: "none" }
  }

  pure def operations(state: State): Set[str] = match state.phase {
    | Idle => Set("preview", "confirm", "retry", "restart", "ackResult", "ackHistory", "ackFirst", "ackWrong", "stageNext")
    | Admitted => Set("record", "reserveFailed", "restart", "launch")
    | Recorded => Set("launch", "restart", "ackHistory")
    | Running => Set("apply", "knownResult", "unknownResult", "finishRecordFailed", "restart", "ackHistory")
    | RefUpdated => Set("knownResult", "unknownResult", "finishRecordFailed", "restart", "ackHistory")
  }

  pure def violations(state: State): Set[str] =
    (if (state.unrecordedRun) Set("RecordBeforeGit") else Set())
    .union(if (state.receipt != state.unacknowledged) Set("RetainUntilAcknowledged") else Set())
    .union(if (state.invalidAck) Set("ExactAcknowledgement") else Set())
    .union(if (state.previewWhilePending) Set("PendingBlocksPreview") else Set())
    .union(if (state.writes.length() != state.writes.indices().map(i => state.writes[i]).size())
      Set("OneUpdatePerRequest") else Set())

  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), state => operations(state).map(operation => step(state, operation, fault)),
      violations, explorationLimit)

  pure def operationSteps(operation: str): List[str] =
    if (operation == "commit") List("confirm", "record", "launch", "apply", "knownResult")
    else if (operation == "knownFailure") List("confirm", "record", "launch", "knownResult")
    else if (operation == "lostAfterApply") List("confirm", "record", "launch", "apply", "unknownResult")
    else if (operation == "lostBeforeApply") List("confirm", "record", "launch", "unknownResult")
    else if (operation == "reserveFailed") List("confirm", "reserveFailed")
    else if (operation == "finishRecordFailed") List("confirm", "record", "launch", "apply", "finishRecordFailed")
    else List(operation)

  pure def trace(actions: List[str]): List[List[str]] =
    actions.foldl({ state: initial, observations: List() }, (history, operation) => {
      val state = operationSteps(operation).foldl(history.state,
        (before, nested) => step(before, nested, "none"))
      val observation = List(operation, state.reply,
        if (state.receipt == 0) "none" else if (state.receiptResult == "none") "unrecorded" else state.receiptResult,
        if (state.writes.length() == 0) "zero" else if (state.writes.length() == 1) "one" else "two")
      { state: state, observations: history.observations.append(observation) }
    }).observations

  pure val replayCases = List(
    List("preview", "commit", "restart", "retry", "preview", "ackWrong", "ackResult", "retry"),
    List("preview", "knownFailure", "restart", "retry", "ackResult"),
    List("preview", "lostAfterApply", "restart", "retry", "preview", "ackResult", "ackWrong", "ackHistory",
      "stageNext", "preview", "retry", "commit", "ackFirst", "ackResult"),
    List("preview", "lostBeforeApply", "restart", "preview", "ackResult", "ackHistory", "preview", "retry", "commit", "ackResult"),
    List("preview", "reserveFailed", "restart", "preview", "retry", "commit", "ackResult"),
    List("preview", "finishRecordFailed", "restart", "preview", "retry", "ackResult", "ackHistory")
  ).foldl(List(), (cases, operations) => cases.append(trace(operations)))

  pure def reachableOutcomes(states: Set[State]): bool = and {
    states.exists(state => state.receipt != 0 and state.writes.length() == 0 and state.receiptResult == "unknown"),
    states.exists(state => state.receipt != 0 and state.writes.length() == 1 and state.receiptResult == "none"),
    states.exists(state => state.receipt != 0 and state.writes.length() == 1 and state.receiptResult == "unknown"),
    states.exists(state => state.receipt == 0 and state.writes.length() == 2)
  }

  run completeTest = {
    val normal = check("none")
    and {
      normal.failures == Set(),
      normal.frontier == Set(),
      reachableOutcomes(normal.seen),
      check("earlyLaunch").failures.contains("RecordBeforeGit"),
      check("forgetReceipt").failures.contains("RetainUntilAcknowledged"),
      check("foreignAck").failures.contains("ExactAcknowledgement"),
      check("unknownAck").failures.contains("ExactAcknowledgement"),
      check("activeAck").failures.contains("ExactAcknowledgement"),
      check("ignoreRecovery").failures.contains("PendingBlocksPreview")
    }
  }
}
