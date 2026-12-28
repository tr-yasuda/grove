module AngularTemplate {
  import Exploration.* from "./Exploration"

  // A single Angular ownership request can outlive its view or connection.
  type State = {
    owner: str, view: int, connected: bool, currentOwner: bool, receipt: str
  }

  pure val owners = Set("local", "other-package", "no-component")
  pure val initial = owners.map(owner => {
    { owner: owner, view: 1, connected: true, currentOwner: true, receipt: "pending" }
  })

  pure def successors(s: State, fault: str): Set[State] =
    if (s.receipt != "pending") Set(s) else Set(
      s,
      { ...s, view: 2 },
      { ...s, connected: false },
      { ...s, currentOwner: false },
      { ...s, receipt:
        if ((s.view != 1 or not(s.connected)) and fault != "late") "stale"
        else if ((s.owner == "local" or fault == "unowned") and
                 (s.currentOwner or fault == "replaced")) "synced"
        else "unsupported" }
    )

  pure def violations(s: State): Set[str] =
    if (s.receipt != "synced") Set()
    else if (s.owner != "local" or not(s.currentOwner)) Set("ConfirmedLocalOwner")
    else if (s.view != 1 or not(s.connected)) Set("CurrentViewOnly")
    else Set()

  pure def receipts(states: Set[State]): List[List[str]] = {
    pure def receipt(owner: str, view: int, connected: bool): str =
      states.filter(s =>
        s.owner == owner and s.view == view and s.connected == connected and s.currentOwner and
        s.receipt != "pending"
      ).map(s => s.receipt).getOnlyElement()
    List(
      List("external", receipt("local", 1, true)),
      List("plain", receipt("no-component", 1, true)),
      List("foreign", receipt("other-package", 1, true)),
      List("switched", receipt("local", 2, true)),
      List("stopped", receipt("local", 1, false))
    )
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(initial, s => successors(s, fault), violations, explorationLimit)

  var template: State
  action init = {
    nondet state = initial.oneOf()
    template' = state
  }
  action step = {
    nondet following = successors(template, "none").oneOf()
    template' = following
  }
  val safe = violations(template) == Set()
}
