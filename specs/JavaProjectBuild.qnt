module JavaProjectBuild {
  import Exploration.* from "./Exploration"

  type State = {
    change: str, approval: str, sent: bool, invalidDispatch: bool,
    result: str, invalidDisplay: bool, outcomeUnknown: bool, blocked: bool
  }

  pure val initial = Set({
    change: "none", approval: "none", sent: false, invalidDispatch: false,
    result: "none", invalidDisplay: false, outcomeUnknown: false, blocked: false
  })

  pure def successors(s: State, fault: str): Set[State] =
    if (s.result != "none") Set(s) else
    Set(s,
      if (s.change == "none" and not(s.sent) and s.approval == "none")
        { ...s, approval: "pending" } else s,
      if (not(s.sent) and s.approval == "pending")
        { ...s, approval: "cancelled" } else s,
      if (s.change == "none") { ...s, change: "disk" } else s,
      if (s.change == "none") { ...s, change: "view" } else s,
      if (s.change == "none") { ...s, change: "project" } else s,
      if (s.change == "none") { ...s, change: "connection" } else s,
      if (s.change == "none" and not(s.sent)) { ...s, change: "output" } else s,
      if (not(s.sent) and (fault == "approval" or
          (s.approval == "pending" and (s.change == "none" or fault == "recheck"))))
        { ...s, sent: true, approval: "consumed",
          invalidDispatch: s.approval != "pending" or s.change != "none" } else s,
      if (s.sent)
        { ...s, result: if (s.change == "none" or fault == "late") "displayed" else "ignored",
          invalidDisplay: s.change != "none" and fault == "late" } else s,
      if (s.sent)
        { ...s, outcomeUnknown: true,
          blocked: fault != "forgetUnknown" or s.change == "none",
          result: if (s.change == "none") "unknown" else "ignored" } else s
    )

  pure def violations(s: State): Set[str] =
    if (s.invalidDispatch) Set("ExactBuildApproval")
    else if (s.invalidDisplay) Set("CurrentBuildOnly")
    else if (s.outcomeUnknown and not(s.blocked)) Set("UnknownRequiresReconnect")
    else Set()

  pure def reachable(states: Set[State]): bool = and {
    states.exists(s => s.result == "displayed"),
    states.exists(s => s.result == "unknown" and s.blocked),
    unknownAfterView(states) == "unknown",
    states.exists(s => s.change == "output" and s.approval == "pending" and not(s.sent)),
    states.exists(s => s.approval == "cancelled" and not(s.sent)),
    Set("disk", "view", "project", "connection").forall(reason =>
      states.exists(s => s.change == reason and s.approval == "pending" and not(s.sent)) and
      states.exists(s => s.change == reason and s.result == "ignored")),
  }

  pure def replayCases(states: Set[State]): List[List[str]] = {
    Set("disk", "view", "project", "connection").fold(List(), (rows, reason) =>
      rows.append(List("before", reason,
        if (states.exists(s => s.change == reason and s.approval == "pending" and not(s.sent)))
          "stale" else "missing"))
      .append(List("after", reason,
        if (states.exists(s => s.change == reason and s.result == "ignored" and not(s.outcomeUnknown)))
          "changedDuringBuild" else "missing")))
    .append(List("before", "output",
      if (states.exists(s => s.change == "output" and s.approval == "pending" and not(s.sent)))
        "stale" else "missing"))
  }

  pure def unknownAfterView(states: Set[State]): str =
    if (states.exists(s => s.change == "view" and s.result == "ignored" and s.outcomeUnknown and s.blocked))
      "unknown" else "missing"

  pure def check(fault: str): ExplorationResult[State] =
    explore(initial, s => successors(s, fault), violations, explorationLimit)
}
