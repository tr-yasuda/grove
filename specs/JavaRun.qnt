module JavaRun {
  import Exploration.* from "./Exploration"
  type Phase = Idle | Review | Compiling | Running | Paused | Stopping | Finished | Connecting
  type Event = Approve | Compiled | Pause | ExceptionPause | Move | Stop | Cleaned | LaunchGradle | AttachGradle
  type ExceptionMode = Off | Uncaught | Caught | Both
  type PauseReason = NoPause | LineOrStep | CaughtException | UncaughtException
  pure val exceptionModes = List(Off, Uncaught, Caught, Both)
  pure def matchesException(mode: ExceptionMode, caught: bool): bool =
    mode == Both or (caught and mode == Caught) or (not(caught) and mode == Uncaught)
  pure def advance(phase: Phase, current: bool, valid: bool, event: Event): Phase =
    if (not(current)) phase else match event {
      | Approve => if (phase == Review and valid) Compiling else phase
      | Compiled => if (phase != Compiling) phase else if (valid) Running else Stopping
      | LaunchGradle => if (phase != Compiling) phase else if (valid) Connecting else Stopping
      | AttachGradle => if (phase != Connecting) phase else if (valid) Running else Stopping
      | Pause => if (phase == Running) Paused else phase
      | ExceptionPause => if (phase == Running and valid) Paused else phase
      | Move => if (phase == Paused and valid) Running else phase
      | Stop => if (phase == Compiling or phase == Connecting or phase == Running or phase == Paused) Stopping else phase
      | Cleaned => if (phase == Stopping and valid) Finished else phase
    }

  type State = {
    phase: Phase, versionMatches: bool, owned: bool, approved: bool,
    host: bool, target: bool, descendants: bool, invalidEffect: bool,
    exceptionMode: ExceptionMode, pauseReason: PauseReason, invalidException: bool
  }
  pure val initial: State = {
    phase: Idle, versionMatches: true, owned: true, approved: false,
    host: false, target: false, descendants: false, invalidEffect: false,
    exceptionMode: Off, pauseReason: NoPause, invalidException: false
  }
  pure val phases = List(Idle, Review, Compiling, Running, Paused, Stopping, Finished, Connecting)
  pure val events = List(Approve, Compiled, Pause, ExceptionPause, Move, Stop, Cleaned, LaunchGradle, AttachGradle)
  pure val flags = List(false, true)
  pure def receive(s: State, fault: str, event: Event, current: bool, matches: bool): State = {
    val entitled = s.owned and s.versionMatches
    val inputsMatch = if (event == Move) matches
      else if (event == AttachGradle) entitled and matches
      else if (event == Cleaned) not(s.host or s.target or s.descendants)
      else entitled
    val valid = inputsMatch or (fault == "unverified" and event == Compiled)
      or (fault == "descendants" and event == Cleaned)
      or (fault == "pauseGeneration" and event == Move)
      or (fault == "workerOwnership" and event == AttachGradle and entitled)
    val following = advance(s.phase, current or fault == "generation", valid, event)
    val launch = s.phase == Compiling and following.in(Set(Running, Connecting))
    val attach = s.phase == Connecting and following == Running
    val accept = s.phase == Review and following == Compiling
    {
      ...s,
      phase: following,
      pauseReason: if (following != Paused) NoPause
        else if (s.phase != Paused) LineOrStep else s.pauseReason,
      approved: s.approved or accept,
      host: s.host or accept,
      target: s.target or launch,
      descendants: s.descendants or launch,
      invalidEffect: s.invalidEffect or (launch and not(entitled and s.approved and current))
        or (attach and not(entitled and s.approved and current and matches))
        or (following != s.phase and (not(current) or (event == Move and not(matches)))),
    }
  }
  pure def receiveException(s: State, fault: str, caught: bool, ownedFrame: bool, current: bool): State = {
    val selected = matchesException(s.exceptionMode, caught)
    val valid = (selected or fault == "exceptionMode") and (ownedFrame or fault == "foreignFrame")
    val following = advance(s.phase, current or fault == "exceptionGeneration", valid, ExceptionPause)
    if (following == s.phase) s else {
      ...s, phase: following, pauseReason: if (caught) CaughtException else UncaughtException,
      invalidEffect: s.invalidEffect or not(current),
      invalidException: s.invalidException or not(selected and ownedFrame)
    }
  }
  pure def successors(s: State, fault: str): Set[State] = {
    val review = if (s.phase.in(Set(Idle, Review, Finished)))
      exceptionModes.foldl(Set(), (options, mode) => options.union(Set({
        ...s, phase: Review, versionMatches: true, approved: false, exceptionMode: mode
      }))) else Set()
    val edit = Set(false, true).map(owned => { ...s, owned: owned, versionMatches: false })
    val exit = if (s.phase.in(Set(Compiling, Connecting, Running, Paused, Stopping)))
      Set({ ...s, phase: Stopping, pauseReason: NoPause, host: false, target: false }) else Set()
    val drained = if (s.phase == Stopping) Set({ ...s, descendants: false }) else Set()
    val received = Set(Approve, Compiled, Pause, Move, Stop, Cleaned, LaunchGradle, AttachGradle).fold(Set(), (out, event) =>
      out.union(Set(false, true).fold(Set(), (steps, current) =>
        steps.union(Set(false, true).map(matches => receive(s, fault, event, current, matches))))))
    val exceptions = Set(false, true).fold(Set(), (out, caught) =>
      out.union(Set(false, true).fold(Set(), (steps, ownedFrame) =>
        steps.union(Set(false, true).map(current => receiveException(s, fault, caught, ownedFrame, current))))))
    review.union(edit).union(exit).union(drained).union(received).union(exceptions)
  }
  pure def violations(s: State): Set[str] =
    (if (s.invalidEffect) Set("ExactExecution") else Set())
      .union(if (s.phase == Finished and (s.host or s.target or s.descendants))
        Set("GroupStopped") else Set())
      .union(if (s.invalidException) Set("SelectedException") else Set())
  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), s => successors(s, fault), violations, explorationLimit)
  pure val transitionMatrix = phases.indices().map(phase =>
    events.indices().map(event => flags.indices().map(current => flags.indices().map(valid => {
      val following = advance(phases[phase], flags[current], flags[valid], events[event])
      val result = phases.indices().fold(-1, (found, index) => if (phases[index] == following) index else found)
      List(phase, event, current, valid, result)
    })))).flatten().flatten().flatten().fold(List(), (rows, row) => rows.append(row))
  pure def mayInspectValue(phase: Phase, sameExecution: bool, samePause: bool): bool =
    phase == Paused and sameExecution and samePause

  type Inspection = {
    phase: Phase, pending: bool, resuming: bool, displayed: bool, invalid: bool
  }
  pure val firstInspection: Inspection = {
    phase: Running, pending: false, resuming: false, displayed: false, invalid: false
  }
  pure def inspectionSteps(s: Inspection, fault: str): Set[Inspection] = {
    val transitions = Set(Pause, Move, Stop, Cleaned).map(event => {
      val phase = if (s.resuming and event == Pause) s.phase else advance(s.phase, true, true, event)
      if (phase == s.phase) s else {
        ...s, phase: phase, pending: event == Move and s.pending,
        resuming: event == Move, displayed: false
      }
    })
    val acknowledged = if (s.resuming and not(s.pending)) { ...s, resuming: false } else s
    val timedOut = if (s.pending or s.resuming) {
      ...s, phase: Stopping, pending: false, resuming: false, displayed: false
    } else s
    val messages = flags.indices().fold(Set(), (states, execution) =>
      states.union(flags.indices().fold(Set(), (responsesByPause, pause) => {
        val sameExecution = flags[execution]
        val samePause = flags[pause]
        val scoped = mayInspectValue(s.phase, sameExecution, samePause)
        val request = if (scoped and not(s.pending)) { ...s, pending: true } else s
        val responses = Set(false, true).map(correlated => {
          val allowed = scoped or (fault == "inspectionScope" and s.phase == Paused)
          val received = s.pending and allowed and (correlated or fault == "inspectionRequest")
          if (received) {
            ...s, pending: false, displayed: true,
            invalid: s.invalid or not(scoped and correlated)
          } else if (s.resuming and s.pending and correlated and sameExecution) {
            ...s, pending: false
          } else s
        })
        responsesByPause.union(Set(request)).union(responses)
      })))
    transitions.union(messages).union(Set(acknowledged, timedOut))
  }
  pure def checkInspection(fault: str): ExplorationResult[Inspection] =
    explore(Set(firstInspection), state => inspectionSteps(state, fault),
      state => if (state.invalid or (state.displayed and state.phase != Paused))
        Set("ExactInspection") else Set(), explorationLimit)
  pure val inspectionMatrix = phases.indices().map(phase =>
    flags.indices().map(current => flags.indices().map(pause => {
      val allowed = if (mayInspectValue(phases[phase], flags[current], flags[pause])) 1 else 0
      List(phase, current, pause, allowed)
    }))).flatten().flatten().fold(List(), (rows, row) => rows.append(row))
  var execution: State
  action init = execution' = initial
  action step = {
    nondet following = successors(execution, "none").oneOf()
    execution' = following
  }
  val safe = violations(execution) == Set()
}
