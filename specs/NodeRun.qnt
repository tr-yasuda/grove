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

  type State = { phase: str, generation: int, pauseId: int, group: bool,
                 owner: int, target: int, stamp: int, event: str, previous: str }
  var state: State

  action init = state' = {
    phase: "idle", generation: 0, pauseId: 0, group: false,
    owner: 0, target: 0, stamp: 0, event: "", previous: "idle"
  }

  action applyEvent(event: str, oldRun: bool, oldPause: bool): bool = {
    val target = if (oldRun) state.generation - 1 else state.generation
    val stamp = if (oldPause) state.pauseId - 1 else state.pauseId
    val requiresGroup = event.in(Set("ready", "pause", "resume"))
    val current = target == state.generation and (not(requiresGroup) or state.group)
    val nextPhase = advance(state.phase, current, stamp == state.pauseId, event)
    val acceptedStart = nextPhase == "starting" and state.phase != "starting"
    val spawned = event == "spawn" and state.phase == "starting" and not(oldRun)
    val closed = nextPhase == "finished" and state.phase == "stopping"
    state' = {
      phase: nextPhase,
      generation: if (acceptedStart) state.generation + 1 else state.generation,
      pauseId: if (nextPhase == "paused" and state.phase != "paused") state.pauseId + 1 else state.pauseId,
      group: (state.group or spawned) and not(closed),
      owner: if (spawned) state.generation else state.owner,
      target: target, stamp: stamp, event: event, previous: state.phase
    }
  }

  action step = {
    nondet event = Set("start", "spawn", "ready", "pause", "move", "resume", "stop", "close").oneOf()
    nondet oldRun = Set(false, true).oneOf()
    nondet oldPause = Set(false, true).oneOf()
    applyEvent(event, oldRun, oldPause)
  }

  val safe = and {
    state.group implies state.owner == state.generation,
    state.phase.in(Set("idle", "finished")) implies not(state.group),
    state.phase.in(Set("running", "paused", "moving")) implies state.group,
    state.event == "move" and state.stamp != state.pauseId implies state.phase == state.previous,
    state.event == "close" and state.target != state.generation implies state.phase == state.previous,
    state.event == "resume" and state.previous == "stopping" implies state.phase == "stopping",
    not(canLocate(true, false, true)),
    not(canLocate(false, true, true)),
    not(canLocate(true, true, false))
  }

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
}
