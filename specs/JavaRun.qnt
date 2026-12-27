module JavaRun {
  import Exploration.* from "./Exploration"
  type Phase = Idle | Review | Compiling | Running | Paused | Stopping | Finished
  type Event = Approve | Compiled | Pause | ExceptionPause | Move | Stop | Cleaned
  type ExceptionMode = Off | Uncaught | Caught | Both
  type PauseReason = NoPause | LineOrStep | CaughtException | UncaughtException
  pure val exceptionModes = List(Off, Uncaught, Caught, Both)
  pure def matchesException(mode: ExceptionMode, caught: bool): bool =
    mode == Both or (caught and mode == Caught) or (not(caught) and mode == Uncaught)
  pure def advance(phase: Phase, current: bool, valid: bool, event: Event): Phase =
    if (not(current)) phase else match event {
      | Approve => if (phase == Review and valid) Compiling else phase
      | Compiled => if (phase != Compiling) phase else if (valid) Running else Stopping
      | Pause => if (phase == Running) Paused else phase
      | ExceptionPause => if (phase == Running and valid) Paused else phase
      | Move => if (phase == Paused and valid) Running else phase
      | Stop => if (phase == Compiling or phase == Running or phase == Paused) Stopping else phase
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
  pure val phases = List(Idle, Review, Compiling, Running, Paused, Stopping, Finished)
  pure val events = List(Approve, Compiled, Pause, ExceptionPause, Move, Stop, Cleaned)
  pure val flags = List(false, true)
  pure def receive(s: State, fault: str, event: Event, current: bool, matchingPause: bool): State = {
    val entitled = s.owned and s.versionMatches
    val inputsMatch = if (event == Move) matchingPause
      else if (event == Cleaned) not(s.host or s.target or s.descendants)
      else entitled
    val valid = inputsMatch or (fault == "unverified" and event == Compiled)
      or (fault == "descendants" and event == Cleaned)
      or (fault == "pauseGeneration" and event == Move)
    val following = advance(s.phase, current or fault == "generation", valid, event)
    val launch = s.phase == Compiling and following == Running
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
        or (following != s.phase and (not(current) or (event == Move and not(matchingPause)))),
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
    val exit = if (s.phase.in(Set(Compiling, Running, Paused, Stopping)))
      Set({ ...s, phase: Stopping, pauseReason: NoPause, host: false, target: false }) else Set()
    val drained = if (s.phase == Stopping) Set({ ...s, descendants: false }) else Set()
    val received = Set(Approve, Compiled, Pause, Move, Stop, Cleaned).fold(Set(), (out, event) =>
      out.union(Set(false, true).fold(Set(), (steps, current) =>
        steps.union(Set(false, true).map(matchingPause => receive(s, fault, event, current, matchingPause))))))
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
  var execution: State
  action init = execution' = initial
  action step = {
    nondet following = successors(execution, "none").oneOf()
    execution' = following
  }
  val safe = violations(execution) == Set()
}
