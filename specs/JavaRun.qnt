module JavaRun {
  import Exploration.* from "./Exploration"
  type Phase = Idle | Review | Compiling | Running | Paused | Stopping | Finished
  type Event = Approve | Compiled | Pause | Move | Stop | Cleaned
  pure def advance(phase: Phase, current: bool, valid: bool, event: Event): Phase =
    if (not(current)) phase else match event {
      | Approve => if (phase == Review and valid) Compiling else phase
      | Compiled => if (phase != Compiling) phase else if (valid) Running else Stopping
      | Pause => if (phase == Running) Paused else phase
      | Move => if (phase == Paused and valid) Running else phase
      | Stop => if (phase == Compiling or phase == Running or phase == Paused) Stopping else phase
      | Cleaned => if (phase == Stopping and valid) Finished else phase
    }

  type State = {
    phase: Phase, versionMatches: bool, owned: bool, approved: bool,
    host: bool, target: bool, descendants: bool, invalidEffect: bool
  }
  pure val initial: State = {
    phase: Idle, versionMatches: true, owned: true, approved: false,
    host: false, target: false, descendants: false, invalidEffect: false
  }
  pure val phases = List(Idle, Review, Compiling, Running, Paused, Stopping, Finished)
  pure val events = List(Approve, Compiled, Pause, Move, Stop, Cleaned)
  pure val flags = List(false, true)
  pure def receive(s: State, fault: str, event: Event, current: bool, matchingPause: bool): State = {
    val entitled = s.owned and s.versionMatches
    val inputsMatch = if (event == Move) matchingPause
      else if (event == Cleaned) not(s.host or s.target or s.descendants)
      else entitled
    val valid = inputsMatch or (fault == "unverified" and event == Compiled)
      or (fault == "descendants" and event == Cleaned)
    val following = advance(s.phase, current or fault == "generation", valid, event)
    val launch = s.phase == Compiling and following == Running
    val accept = s.phase == Review and following == Compiling
    {
      ...s,
      phase: following,
      approved: s.approved or accept,
      host: s.host or accept,
      target: s.target or launch,
      descendants: s.descendants or launch,
      invalidEffect: s.invalidEffect or (launch and not(entitled and s.approved and current))
        or (following != s.phase and not(current)),
    }
  }
  pure def successors(s: State, fault: str): Set[State] = {
    val review = if (s.phase.in(Set(Idle, Review, Finished)))
      Set({ ...s, phase: Review, versionMatches: true, approved: false }) else Set()
    val edit = Set(false, true).map(owned => { ...s, owned: owned, versionMatches: false })
    val exit = if (s.phase.in(Set(Compiling, Running, Paused, Stopping)))
      Set({ ...s, phase: Stopping, host: false, target: false }) else Set()
    val drained = if (s.phase == Stopping) Set({ ...s, descendants: false }) else Set()
    val received = Set(Approve, Compiled, Pause, Move, Stop, Cleaned).fold(Set(), (out, event) =>
      out.union(Set(false, true).fold(Set(), (steps, current) =>
        steps.union(Set(false, true).map(matchingPause => receive(s, fault, event, current, matchingPause))))))
    review.union(edit).union(exit).union(drained).union(received)
  }
  pure def violations(s: State): Set[str] =
    (if (s.invalidEffect) Set("ExactExecution") else Set())
      .union(if (s.phase == Finished and (s.host or s.target or s.descendants))
        Set("GroupStopped") else Set())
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
