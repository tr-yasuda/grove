// 2 セッション。リストの添字は 0, 1、作業先と承認キーは 1, 2。
module Sessions {
  import Exploration.* from "./Exploration"
  type State = {
    cwd: List[int], phase: List[str], archived: Set[int],
    turns: List[int], pending: List[Set[int]], used: Set[int],
    online: bool, invalidReply: bool
  }
  pure val sessions = Set(0, 1)
  pure val trees = Set(1, 2)
  pure val tickets = Set(1, 2)
  pure val active = Set("running", "waiting")
  pure val terminal = Set("failed", "completed", "interrupted")
  pure val idle = List(0, 0)
  pure val emptyQueues: List[Set[int]] = List(Set(), Set())
  pure val initialStates: Set[State] = Set({
    cwd: idle, phase: List("absent", "absent"), archived: Set(),
    turns: idle, pending: emptyQueues, used: Set(), online: true, invalidReply: false
  })

  pure def outstanding(s: State): Set[int] = s.pending[0].union(s.pending[1])

  pure def replies(s: State, i: int, fault: str): Set[State] = {
    val available = if (fault == "foreign") outstanding(s)
      else if (fault == "replay") s.pending[i].union(s.used.exclude(outstanding(s)))
      else s.pending[i]
    available.map(ticket => {
      val remaining = s.pending[i].exclude(Set(ticket))
      { ...s, pending: s.pending.replaceAt(i, remaining),
        phase: s.phase.replaceAt(i, if (remaining == Set()) "running" else "waiting"),
        invalidReply: not(s.pending[i].contains(ticket)) }
    })
  }

  pure def sessionSteps(s: State, i: int, fault: str): Set[State] = {
    val addTree = trees.filter(tree => fault == "share" or
      sessions.forall(j => s.cwd[j] != tree)).map(tree =>
        { ...s, cwd: s.cwd.replaceAt(i, tree), phase: s.phase.replaceAt(i, "ready") })
    val archive = if (s.turns[i] != 0) Set() else Set({ ...s, archived:
      if (s.archived.contains(i)) s.archived.exclude(Set(i)) else s.archived.union(Set(i)) })
    val reserve = if (not(s.archived.contains(i)) and (s.turns[i] == 0 or fault == "duplicate"))
      Set({ ...s, turns: s.turns.replaceAt(i, s.turns[i] + 1), phase: s.phase.replaceAt(i, "running") })
      else Set()
    val request = tickets.exclude(s.used).map(ticket =>
      { ...s, used: s.used.union(Set(ticket)), phase: s.phase.replaceAt(i, "waiting"),
        pending: s.pending.replaceAt(i, s.pending[i].union(Set(ticket))) })
    val finish = terminal.map(result => { ...s, phase: s.phase.replaceAt(i, result),
      turns: s.turns.replaceAt(i, 0), pending: s.pending.replaceAt(i, Set()) })
    if (s.phase[i] == "absent") addTree
    else if (s.turns[i] == 1) reserve.union(request).union(replies(s, i, fault)).union(finish)
    else archive.union(reserve)
  }

  pure def successors(s: State, fault: str): Set[State] =
    if (s.online)
      sessions.map(i => sessionSteps(s, i, fault)).flatten()
        .union(Set({ ...s, online: false, turns: idle, pending: emptyQueues }))
    else Set({ ...s, online: true,
      phase: s.phase.foldl(List(), (phases, phase) => phases.append(
        if (active.contains(phase) and fault != "skipRecovery") "interrupted" else phase)) })

  pure def consistent(s: State): bool = and {
    s.archived.subseteq(sessions),
    outstanding(s).subseteq(s.used), s.used.subseteq(tickets),
    not(s.online) implies (s.turns == idle and s.pending == emptyQueues),
    s.pending[0].intersect(s.pending[1]) == Set(),
    sessions.forall(i => and {
      s.phase[i].in(active.union(terminal).union(Set("ready","absent"))),
      (s.phase[i] == "absent") iff (s.cwd[i] == 0),
      s.cwd[i].in(trees.union(Set(0))),
      s.archived.contains(i) implies (s.turns[i] == 0 and s.cwd[i] != 0),
      (s.turns[i] == 1) iff (s.online and active.contains(s.phase[i])),
      (s.pending[i] != Set()) iff (s.online and s.phase[i] == "waiting")
    })
  }

  pure def violations(s: State): Set[str] =
    (if (sessions.forall(i => s.turns[i].in(0.to(1)))) Set() else Set("OneTurn"))
    .union(if (s.invalidReply) Set("NoForeignOrStaleReply") else Set())
    .union(if (s.cwd[0] != 0 and s.cwd[0] == s.cwd[1]) Set("UniqueWorktree") else Set())
    .union(if (consistent(s)) Set() else Set("Consistent"))

  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)
  pure def persisted(s: State): List[str] =
    s.phase.concat(range(0, 2).foldl(List(), (flags, i) =>
      flags.append(if (s.archived.contains(i)) "1" else "0")))
  pure def recoveries(reached: Set[State]): List[List[List[str]]] =
    reached.filter(s => not(s.online)).map(s => successors(s, "none").map(t => List(persisted(s), persisted(t))))
      .flatten().fold(List(), (pairs, pair) => pairs.append(pair))

  var current: State
  action init = nondet first = initialStates.oneOf() { current' = first }
  action step = nondet following = successors(current, "none").oneOf() { current' = following }
  val safe = violations(current) == Set()
}
