module StagedCommitLauncher {
  import Exploration.* from "./Exploration"

  type Parent = Original | Stopped | Reopened
  type Launcher = NotStarted | BeforeLock | AwaitingPermission | RunningGit | Exited
  type State = {
    parent: Parent, launcher: Launcher, receipt: bool, permission: bool,
    updated: bool, acknowledged: bool, lateUpdate: bool, reply: str
  }

  pure val initial: State = {
    parent: Original, launcher: NotStarted, receipt: false, permission: false,
    updated: false, acknowledged: false, lateUpdate: false, reply: "none"
  }

  pure def holdsLock(state: State): bool =
    Set(AwaitingPermission, RunningGit).contains(state.launcher)

  pure def ready(state: State, fault: str): bool =
    (state.parent == Reopened or (state.parent == Original and state.launcher == Exited)) and
    (not(holdsLock(state)) or fault == "ignoreLock")

  pure def step(state: State, operation: str, fault: str): State =
    if (operation == "record") { ...state, receipt: true, reply: "none" }
    else if (operation == "spawn") { ...state, launcher: BeforeLock }
    else if (operation == "lock") { ...state, launcher: AwaitingPermission }
    else if (operation == "permit") {
      if (state.parent == Original and (holdsLock(state) or fault == "earlyPermit"))
        { ...state, permission: true }
      else state
    }
    else if (operation == "startGit") {
      if (state.permission or fault == "withoutPermit")
        { ...state, launcher: RunningGit }
      else state
    }
    else if (operation == "update") {
      { ...state, updated: true, lateUpdate: state.acknowledged }
    }
    else if (operation == "exit") { ...state, launcher: Exited, reply: "none" }
    else if (operation == "stopParent") { ...state, parent: Stopped, reply: "none" }
    else if (operation == "reopen") { ...state, parent: Reopened, reply: "none" }
    else if (operation == "ready")
      { ...state, reply: if (ready(state, fault)) "ready" else "waiting" }
    else if (operation == "ackHistory") {
      if (state.receipt and ready(state, fault))
        { ...state, receipt: false, acknowledged: true, reply: "acknowledged" }
      else { ...state, reply: "rejected" }
    }
    else state

  pure def operations(state: State): Set[str] = {
    val parent = match state.parent {
      | Original => Set("stopParent", "ready", "ackHistory").union(
          if (state.launcher == NotStarted and not(state.receipt)) Set("record") else Set())
      | Stopped => Set("reopen")
      | Reopened => Set("ready", "ackHistory")
    }
    val launcher = match state.launcher {
      | NotStarted => if (state.parent == Original and state.receipt) Set("spawn") else Set()
      | BeforeLock => Set("lock", "permit", "exit")
      | AwaitingPermission => Set("permit", "startGit", "exit")
      | RunningGit => if (state.updated) Set("exit") else Set("update", "exit")
      | Exited => Set()
    }
    parent.union(launcher)
  }

  pure def violations(state: State): Set[str] =
    if (state.lateUpdate) Set("NoUpdateAfterAcknowledgement") else Set()

  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), state => operations(state).map(operation => step(state, operation, fault)),
      violations, explorationLimit)

  pure def operationSteps(state: State, operation: str): List[str] =
    if (operation == "startBeforeLock") List("record", "spawn")
    else if (operation == "startAfterPermit") List("record", "spawn", "lock", "permit", "startGit")
    else if (operation == "release" and state.launcher == BeforeLock) List("lock", "startGit", "exit")
    else if (operation == "release" and state.launcher == RunningGit) List("update", "exit")
    else List(operation)

  pure def follow(state: State, operation: str, fault: str): State =
    if (operations(state).contains(operation)) step(state, operation, fault) else state

  pure def preLockRace(fault: str): State =
    List("record", "spawn", "stopParent", "reopen", "ready", "ackHistory", "lock", "startGit", "update")
      .foldl(initial, (state, operation) => follow(state, operation, fault))

  pure def trace(actions: List[str]): List[List[str]] =
    actions.foldl({ state: initial, observations: List() }, (history, operation) => {
      val state = operationSteps(history.state, operation).foldl(history.state,
        (state, nested) => follow(state, nested, "none"))
      val observation = List(operation, state.reply,
        if (state.receipt) "pending" else "none",
        if (state.updated) "updated" else "unchanged")
      { state: state, observations: history.observations.append(observation) }
    }).observations

  pure val beforeLockHistory =
    List("startBeforeLock", "stopParent", "reopen", "ready", "ackHistory", "release", "ready")

  pure val afterPermitHistory =
    List("startAfterPermit", "stopParent", "reopen", "ready", "ackHistory", "release", "ready", "ackHistory")

  pure val replayCases = List(trace(beforeLockHistory), trace(afterPermitHistory))

  pure def reachableOutcomes(states: Set[State]): bool = and {
    states.exists(state => state.parent == Reopened and state.launcher == BeforeLock and state.acknowledged),
    states.exists(state => state.parent == Reopened and state.launcher == RunningGit and state.reply == "rejected"),
    states.exists(state => state.parent == Reopened and state.updated and state.acknowledged),
    states.exists(state => state.parent == Stopped and state.launcher == AwaitingPermission and not(state.permission))
  }

  run completeTest = {
    val normal = check("none")
    and {
      normal.failures == Set(),
      normal.frontier == Set(),
      reachableOutcomes(normal.seen),
      check("withoutPermit").failures.contains("NoUpdateAfterAcknowledgement"),
      preLockRace("withoutPermit").lateUpdate,
      preLockRace("none").acknowledged,
      not(preLockRace("none").updated),
      check("earlyPermit").failures.contains("NoUpdateAfterAcknowledgement"),
      check("ignoreLock").failures.contains("NoUpdateAfterAcknowledgement")
    }
  }
}
