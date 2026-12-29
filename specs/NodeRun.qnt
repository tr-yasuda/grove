module NodeRun {
  pure def advance(phase: str, current: bool, pauseMatches: bool, event: str): str =
    if (event == "start" and phase.in(Set("idle", "finished"))) "starting"
    else if (not(current)) phase
    else if (event == "ready" and phase == "starting") "running"
    else if (event == "pause" and phase.in(Set("starting", "running", "moving"))) "paused"
    else if (event == "move" and phase == "paused" and pauseMatches) "moving"
    else if (event == "resume" and phase == "moving") "running"
    else if (event == "stop" and phase.in(Set("starting", "running", "paused", "moving"))) "stopping"
    else if (event == "close" and phase == "stopping") "finished"
    else phase

  pure def canLocate(confirmed: bool, loaded: bool, sameLine: bool): bool =
    confirmed and loaded and sameLine

  pure def profileOnClose(mode: str, current: bool, cancelled: bool, signalled: bool, captured: bool): str =
    if (mode != "cpu" or not(current)) "none"
    else if (cancelled or signalled) "discarded"
    else if (captured) "ready"
    else "unavailable"

  pure def canSignalScriptGroup(leaderExited: bool, signal: str, trigger: str): bool =
    if (trigger == "exit") leaderExited and signal == "untried"
    else not(leaderExited) and signal != "complete"

  type State = { phase: str, generation: int, pauseId: int, group: bool,
                 owner: int, target: int, stamp: int, event: str, previous: str,
                 mode: str, cancelled: bool, captured: bool, profile: str, profileOwner: int,
                 preparation: int, approval: str, approvalOwner: int,
                 leaderExited: bool, groupSignal: str, signalIssued: bool }
  var state: State

  action init = state' = {
    phase: "idle", generation: 0, pauseId: 0, group: false,
    owner: 0, target: 0, stamp: 0, event: "", previous: "idle",
    mode: "run", cancelled: false, captured: false, profile: "none", profileOwner: 0,
    preparation: 0, approval: "none", approvalOwner: 0,
    leaderExited: false, groupSignal: "untried", signalIssued: false
  }

  action applyEvent(event: str, oldRun: bool, oldPause: bool): bool = {
    val target = if (oldRun) state.generation - 1 else state.generation
    val stamp = if (oldPause) state.pauseId - 1 else state.pauseId
    val requiresGroup = event.in(Set("ready", "pause", "resume"))
    val current = target == state.generation and (not(requiresGroup) or state.group)
    val exitNotification = event.in(Set("exit", "exitDenied"))
    val stopRequest = event.in(Set("stop", "stopDenied", "kill"))
    val transition =
      if (event == "startCpu") "start"
      else if (exitNotification or stopRequest or event == "groupUnconfirmed") "stop"
      else event
    val nextPhase = advance(state.phase, current, stamp == state.pauseId, transition)
    val acceptedStart = nextPhase == "starting" and state.phase != "starting"
    val spawned = event == "spawn" and state.phase == "starting" and not(oldRun)
    val closed = nextPhase == "finished" and state.phase == "stopping"
    val leaderExited = not(acceptedStart) and (state.leaderExited or (current and state.group and exitNotification))
    val trigger = if (exitNotification) "exit" else "request"
    val signalIssued = current and state.group and (exitNotification or stopRequest)
      and canSignalScriptGroup(leaderExited, state.groupSignal, trigger)
    val groupSignal =
      if (acceptedStart) "untried"
      else if (signalIssued) (if (event.in(Set("stopDenied", "exitDenied"))) "denied" else "complete")
      else state.groupSignal
    val mode = if (acceptedStart) (if (event == "startCpu") "cpu" else "run") else state.mode
    val cancelled = (state.cancelled or (current and stopRequest and nextPhase == "stopping")) and not(acceptedStart)
    val captured = (state.captured or (current and event == "capture" and state.group and state.mode == "cpu")) and not(acceptedStart)
    val profile =
      if (acceptedStart) "none"
      else if (closed) profileOnClose(mode, current, cancelled, false, captured)
      else state.profile
    state' = {
      phase: nextPhase,
      generation: if (acceptedStart) state.generation + 1 else state.generation,
      pauseId: if (nextPhase == "paused" and state.phase != "paused") state.pauseId + 1 else state.pauseId,
      group: (state.group or spawned) and not(closed),
      owner: if (spawned) state.generation else state.owner,
      target: target, stamp: stamp, event: event, previous: state.phase,
      mode: mode, cancelled: cancelled, captured: captured, profile: profile,
      profileOwner: if (closed and profile == "ready") state.generation else state.profileOwner,
      preparation: state.preparation, approval: state.approval, approvalOwner: state.approvalOwner,
      leaderExited: leaderExited, groupSignal: groupSignal, signalIssued: signalIssued
    }
  }

  pure def confirmationReply(approval: str, requested: int, latest: int): str =
    if (approval == "pending" and requested == latest) "ready" else "changed"

  action requestConfirmation = state' = {
    ...state, preparation: state.preparation + 1, approval: "pending", approvalOwner: 0
  }

  action publishConfirmation(requested: int): bool = {
    val accepted = confirmationReply(state.approval, requested, state.preparation) == "ready"
    state' = {
      ...state,
      approval: if (accepted) "ready" else state.approval,
      approvalOwner: if (accepted) requested else state.approvalOwner
    }
  }

  action invalidateConfirmation = state' = {
    ...state, approval: "none", approvalOwner: 0
  }

  action step = {
    nondet event = Set("start", "startCpu", "spawn", "ready", "pause", "move", "resume", "stop", "stopDenied", "exit", "exitDenied", "groupUnconfirmed", "kill", "capture", "close", "prepareConfirmation", "publishConfirmation", "invalidateConfirmation").oneOf()
    nondet oldRun = Set(false, true).oneOf()
    nondet oldPause = Set(false, true).oneOf()
    if (event == "prepareConfirmation") requestConfirmation
    else if (event == "publishConfirmation")
      publishConfirmation(if (oldRun) state.preparation - 1 else state.preparation)
    else if (event == "invalidateConfirmation") invalidateConfirmation
    else applyEvent(event, oldRun, oldPause)
  }

  val safe = and {
    state.group implies state.owner == state.generation,
    state.phase.in(Set("idle", "finished")) implies not(state.group),
    state.phase.in(Set("running", "paused", "moving")) implies state.group,
    state.event == "move" and state.stamp != state.pauseId implies state.phase == state.previous,
    state.event == "close" and state.target != state.generation implies state.phase == state.previous,
    state.event == "resume" and state.previous == "stopping" implies state.phase == "stopping",
    state.leaderExited and state.event.in(Set("stop", "stopDenied", "kill")) implies not(state.signalIssued),
    state.event == "groupUnconfirmed" and state.previous == "stopping" implies state.phase == "stopping",
    state.approval == "ready" implies (state.approvalOwner == state.preparation and state.preparation > 0),
    state.approval != "ready" implies state.approvalOwner == 0,
    state.profile == "ready" implies
      (state.phase == "finished" and state.mode == "cpu" and not(state.cancelled)
        and state.captured and state.profileOwner == state.generation),
    state.phase != "finished" implies state.profile == "none",
    not(canLocate(true, false, true)),
    not(canLocate(false, true, true)),
    not(canLocate(true, true, false))
  }

  run invalidatedConfirmationTest = init
    .then(requestConfirmation)
    .then(invalidateConfirmation)
    .then(publishConfirmation(1))
    .expect(state.approval == "none")

  run supersededConfirmationTest = init
    .then(requestConfirmation)
    .then(requestConfirmation)
    .then(publishConfirmation(1))
    .expect(state.approval == "pending")
    .then(publishConfirmation(2))
    .expect(state.approval == "ready")

  run stopRetryAfterLeaderExitTest = init
    .then(applyEvent("start", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("ready", false, false))
    .then(applyEvent("exitDenied", false, false))
    .expect(state.signalIssued and state.leaderExited and state.groupSignal == "denied")
    .then(applyEvent("groupUnconfirmed", false, false))
    .then(applyEvent("stop", false, false))
    .expect(not(state.signalIssued) and state.phase == "stopping" and state.group)
    .then(applyEvent("close", false, false))
    .expect(state.phase == "finished" and not(state.group))

  run stopRetryWhileLeaderLivesTest = init
    .then(applyEvent("start", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("ready", false, false))
    .then(applyEvent("stopDenied", false, false))
    .expect(state.signalIssued and not(state.leaderExited) and state.groupSignal == "denied")
    .then(applyEvent("stop", false, false))
    .expect(state.signalIssued and state.groupSignal == "complete")

  run stalePauseTest = init
    .then(applyEvent("start", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("pause", false, false))
    .then(applyEvent("move", false, false))
    .then(applyEvent("pause", false, false))
    .then(applyEvent("move", false, true))
    .expect(state.phase == "paused" and state.pauseId == 2 and state.group)

  run staleCloseTest = init
    .then(applyEvent("start", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("stop", false, false))
    .then(applyEvent("close", false, false))
    .then(applyEvent("start", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("ready", false, false))
    .then(applyEvent("close", true, false))
    .expect(state.phase == "running" and state.generation == 2 and state.owner == 2)
    .then(applyEvent("stop", false, false))
    .then(applyEvent("resume", false, false))
    .then(applyEvent("close", false, false))
    .expect(state.phase == "finished" and not(state.group))

  run profileCloseTest = init
    .then(applyEvent("startCpu", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("ready", false, false))
    .then(applyEvent("capture", false, false))
    .expect(state.profile == "none")
    .then(applyEvent("exit", false, false))
    .then(applyEvent("close", false, false))
    .expect(state.profile == "ready")
    .then(applyEvent("startCpu", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("capture", true, false))
    .then(applyEvent("exit", false, false))
    .then(applyEvent("close", false, false))
    .expect(state.profile == "unavailable")

  run cancelledProfileTest = init
    .then(applyEvent("startCpu", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("ready", false, false))
    .then(applyEvent("stop", false, false))
    .then(applyEvent("capture", false, false))
    .then(applyEvent("close", false, false))
    .expect(state.profile == "discarded" and not(state.group))

  run cancelledAfterExitTest = init
    .then(applyEvent("startCpu", false, false))
    .then(applyEvent("spawn", false, false))
    .then(applyEvent("ready", false, false))
    .then(applyEvent("exit", false, false))
    .then(applyEvent("capture", false, false))
    .then(applyEvent("stop", false, false))
    .then(applyEvent("close", false, false))
    .expect(state.profile == "discarded" and not(state.group))
}
