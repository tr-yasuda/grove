module LanguageServer {
  import Exploration.* from "./Exploration"

  // 各接続のプロジェクトは一度だけ再読込できる。再読込中にも以前の応答が届く。
  type State = {
    approved: bool, connected: bool, stopping: bool, generation: int, owned: bool,
    selected: str, document: int, oldReply: int, oldDocument: int,
    project: str, oldProject: str, delivery: str
  }

  pure val initial = Set({
    approved: false, connected: false, stopping: false, generation: 0, owned: true,
    selected: "A", document: 0, oldReply: 0, oldDocument: 0,
    project: "initial", oldProject: "none", delivery: "none"
  })

  pure def sameDraft(s: State): bool =
    s.connected and s.owned and s.selected == "A" and
    s.oldReply == s.generation and s.oldDocument == s.document

  pure def current(s: State): bool =
    sameDraft(s) and s.project != "reloading" and s.oldProject == s.project

  pure def successors(s: State, fault: str): Set[State] =
    if (s.delivery != "none") Set(s) else
    Set(s,
      if (s.connected) { ...s, connected: false, stopping: true, approved: false } else s,
      if (s.stopping) { ...s, stopping: false } else s,
      if (s.owned) { ...s, owned: false } else s,
      { ...s, selected: if (s.selected == "A") "B" else "A" },
      if (s.connected and s.document == 1) { ...s, document: 2 } else s,
      if (s.connected and s.project == "initial") { ...s, project: "reloading" } else s,
      if (s.connected and s.project == "reloading") { ...s, project: "reloaded" } else s,
      if (s.connected and s.project != "reloading" and s.oldReply == 0)
        { ...s, oldReply: s.generation, oldDocument: s.document, oldProject: s.project } else s,
      if (not(s.connected) and (not(s.stopping) or fault == "premature") and s.owned and s.selected == "A" and s.generation < 2)
        { ...s, approved: true } else s,
      if (not(s.connected) and (s.approved or fault == "auto") and
          (s.owned or fault == "ownership") and (not(s.stopping) or fault == "premature") and
          s.selected == "A" and s.generation < 2)
        { ...s, connected: true, generation: s.generation + 1, document: 1, project: "initial",
          delivery: if (not(s.approved) or not(s.owned)) "unauthorized" else "none" } else s,
      if (s.oldReply > 0)
        { ...s, delivery:
          if (current(s) or fault == "stale" or (fault == "staleProject" and sameDraft(s)))
            "displayed" else "ignored" }
      else s
    )

  pure def violations(s: State): Set[str] =
    if (s.connected and s.stopping) Set("ExitedBeforeReconnect")
    else if (s.delivery == "unauthorized") Set("ExplicitOwnedStart")
    else if (s.delivery == "displayed" and not(current(s))) Set("CurrentDraftOnly")
    else Set()

  pure def reachable(states: Set[State]): bool = and {
    states.exists(s => s.delivery == "displayed"),
    states.exists(s => s.delivery == "ignored" and s.stopping),
    states.exists(s => s.delivery == "ignored" and s.selected == "B"),
    states.exists(s => s.delivery == "ignored" and not(s.owned)),
    states.exists(s => s.delivery == "ignored" and s.document > s.oldDocument),
    states.exists(s => s.delivery == "ignored" and s.generation > s.oldReply),
    reloadedReceipt(states) == "ignored",
    states.exists(s => s.delivery == "displayed" and s.project == "reloaded"),
  }

  pure def reloadedReceipt(states: Set[State]): str =
    if (states.exists(s => sameDraft(s) and s.project == "reloaded" and
        s.oldProject == "initial" and s.delivery == "ignored"))
      "ignored" else "missing"

  pure def receipts(states: Set[State]): List[List[str]] = {
    val playback = states.filter(s => s.delivery == "displayed" or s.delivery == "ignored")
    List(
      List("same", if (playback.exists(s => current(s) and s.delivery == "displayed")) "displayed" else "missing"),
      List("edited", if (playback.exists(s => s.connected and s.document > s.oldDocument and s.delivery == "ignored")) "ignored" else "missing"),
      List("switched", if (playback.exists(s => s.connected and s.selected == "B" and s.delivery == "ignored")) "ignored" else "missing"),
      List("reconnected", if (playback.exists(s => s.connected and s.generation > s.oldReply and s.delivery == "ignored")) "ignored" else "missing"),
      List("replaced", if (playback.exists(s => s.connected and not(s.owned) and s.delivery == "ignored")) "ignored" else "missing")
    )
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(initial, s => successors(s, fault), violations, explorationLimit)

  type JavaSourceSearch = { search: int, requested: int, delivery: str }

  pure def javaSourceSuccessors(s: JavaSourceSearch, ignoreSearch: bool): Set[JavaSourceSearch] =
    if (s.delivery != "none") Set(s) else
    Set(s,
      if (s.search == 1) { ...s, search: 2 } else s,
      if (s.requested == 0) { ...s, requested: s.search } else s,
      if (s.requested > 0) { ...s, delivery:
        if (s.requested == s.search or ignoreSearch) "source" else "stale" } else s
    )

  pure def checkJavaSource(ignoreSearch: bool): ExplorationResult[JavaSourceSearch] =
    explore(Set({ search: 1, requested: 0, delivery: "none" }),
      s => javaSourceSuccessors(s, ignoreSearch),
      s => if (s.delivery == "source" and s.requested != s.search) Set("CurrentDefinitionOnly") else Set(),
      explorationLimit)

  pure def javaSourceReceipts(states: Set[JavaSourceSearch]): List[str] =
    List(
      if (states.exists(s => s.delivery == "source" and s.requested == s.search)) "source" else "missing",
      if (states.exists(s => s.delivery == "stale" and s.requested < s.search)) "stale" else "missing"
    )

  type HierarchyBranch = {
    refreshed: bool, replaced: bool, cancelled: bool, sent: bool, delivery: str
  }

  pure def hierarchySteps(s: HierarchyBranch, fault: str): Set[HierarchyBranch] = {
    val invalid = (s.refreshed and fault != "search") or
      (s.replaced and fault != "parent") or (s.cancelled and fault != "cancel")
    if (s.delivery != "none") Set(s) else
    Set(s,
      { ...s, refreshed: true },
      { ...s, replaced: true },
      if (s.sent) { ...s, cancelled: true } else s,
      if (invalid) { ...s, delivery: "stale" }
      else if (s.sent) { ...s, delivery: "calls" }
      else { ...s, sent: true, delivery: if (s.refreshed or s.replaced) "invalidSend" else "none" }
    )
  }

  pure def checkHierarchy(fault: str): ExplorationResult[HierarchyBranch] =
    explore(Set({ refreshed: false, replaced: false, cancelled: false, sent: false, delivery: "none" }),
      s => hierarchySteps(s, fault),
      s => if (s.delivery == "invalidSend" or
          (s.delivery == "calls" and (s.refreshed or s.replaced or s.cancelled)))
        Set("CurrentBranchOnly") else Set(), explorationLimit)

  pure def hierarchyReceipts(states: Set[HierarchyBranch]): List[str] = {
    val stale = states.filter(s => s.delivery == "stale")
    List(
      if (states.exists(s => s.delivery == "calls")) "calls" else "missing",
      if (stale.exists(s => not(s.sent) and s.replaced and not(s.refreshed))) "stale" else "missing",
      if (stale.exists(s => not(s.sent) and s.refreshed and not(s.replaced))) "stale" else "missing",
      if (stale.exists(s => s.cancelled and not(s.refreshed or s.replaced))) "stale" else "missing",
      if (stale.exists(s => s.sent and s.refreshed and not(s.cancelled or s.replaced))) "stale" else "missing",
      if (stale.exists(s => s.sent and s.replaced and not(s.cancelled or s.refreshed))) "stale" else "missing"
    )
  }

  var connection: State
  action init = {
    nondet state = initial.oneOf()
    connection' = state
  }
  action step = {
    nondet following = successors(connection, "none").oneOf()
    connection' = following
  }
  val safe = violations(connection) == Set()
}
