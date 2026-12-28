// 要求された権限と提示された回答を、空集合を含む全組み合わせで検査する。
module Permissions {
  import Exploration.* from "./Exploration"
  type State = {
    requested: Set[str], offered: Set[str], state: str,
    decision: str, grant: Set[str], scope: str
  }

  pure val rights = Set("network", "files")
  pure val choices = Set("accept", "decline")
  pure val initialStates: Set[State] =
    rights.powerset().map(requested =>
      choices.powerset().map(offered => {
        requested: requested, offered: offered, state: "waiting",
        decision: "none", grant: Set(), scope: "none"
      })
    ).flatten()

  pure def successors(s: State, fault: str): Set[State] = {
    val closed = { ...s, state: "closed", grant: Set(), scope: "none" }
    val available = if (fault == "unavailable") choices else s.offered
    val accepted = if (fault == "escalation") rights else s.requested
    if (s.state != "waiting") Set(closed)
    else Set(closed).union(available.map(choice => {
      ...s, state: "answered", decision: choice,
      grant: if (choice == "accept") accepted else Set(),
      scope: if (fault == "sticky") "session" else "turn"
    }))
  }

  pure def violations(s: State): Set[str] = {
    val onlyOffered = s.decision == "none" or s.offered.contains(s.decision)
    val noExcess = s.grant.subseteq(s.requested) and (s.decision == "accept" or s.grant == Set())
    val turnOnly = Set("none", "turn").contains(s.scope) and
      (s.state == "closed" implies (s.scope == "none" and s.grant == Set()))
    (if (onlyOffered) Set() else Set("OnlyOffered"))
      .union(if (noExcess) Set() else Set("NoExcess"))
      .union(if (turnOnly) Set() else Set("TurnOnly"))
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)

  pure val replyCases = initialStates.map(s => choices.map(choice => {
    val replies = successors(s, "none").filter(nextState =>
      nextState.state == "answered" and nextState.decision == choice)
    val reply = replies.fold(s, (_, nextState) => nextState)
    List(s.requested.contains("network"), s.requested.contains("files"),
      s.offered.contains("accept"), s.offered.contains("decline"), choice == "accept",
      replies.size() == 1, reply.grant.contains("network"),
      reply.grant.contains("files"), reply.scope == "turn")
  })).flatten().fold(List(), (rows, row) => rows.append(row))

  var permission: State
  action init = {
    nondet initial = initialStates.oneOf()
    permission' = initial
  }
  action step = {
    nondet following = successors(permission, "none").oneOf()
    permission' = following
  }
  val safe = violations(permission) == Set()
}
