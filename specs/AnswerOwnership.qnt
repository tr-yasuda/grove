// TurnCoordinator.api.answer が 1 件の許可を確認している間の競合。
// checkout は Git の所有者確認とルートディレクトリの同一性を抽象化する。
// 確認完了は最後の観測値を使う。観測後の外部プロセスの操作は保証しない。
module AnswerOwnership {
  import Exploration.* from "./Exploration"
  type State = {
    checkout: str, request: str, checking: bool, result: str
  }
  pure val initial: State = {
    checkout: "original", request: "current", checking: false, result: "pending"
  }
  pure val initialStates: Set[State] = Set(initial)
  pure val replacements = Set("deleted", "foreign", "copy")
  pure val requests = Set("current", "stopped", "declined", "revised")

  // 再提示は同じ RPC 番号の別の要求。古い確認の完了で新しい要求を止めない。
  pure def finish(s: State, fault: str): State = {
    val owned = or {
      s.checkout == "original",
      fault == "trustGit" and s.checkout == "copy",
      fault == "skipOwner",
    }
    val current = or {
      s.request == "current",
      fault == "reuseId" and s.request == "revised",
      fault == "lateReply" and s.request == "stopped",
      fault == "doubleReply" and s.request == "declined",
    }
    val outcome = if (fault == "stopForeign" and not(owned)) "blocked"
      else if (not(current)) "ignored" else if (owned) "accepted" else "blocked"
    { ...s, checking: false, result: outcome }
  }

  pure def steps(s: State, fault: str): Set[(str, State)] = {
    val stop = { ...s, request: "stopped" }
    val decline = { ...s, request: "declined" }
    val revise = { ...s, request: "revised" }
    val begin = { ...s, checking: true }
    val changed = replacements.map(place => (place, { ...s, checkout: place }))
    val verify = ("finish", finish(s, fault))
    if (s.result != "pending") Set(("idle", s))
    else if (s.request != "current")
      if (s.checking) Set(verify) else Set(("idle", s))
    else changed.union(Set(("stopped", stop), ("declined", decline), ("revised", revise),
      if (s.checking) verify else ("begin", begin)))
  }

  pure def successors(s: State, fault: str): Set[State] =
    steps(s, fault).map(edge => edge._2)

  pure def violations(s: State): Set[str] = {
    val approved = s.result == "accepted"
    val valid = s.checkout == "original"
    val superseded = s.request != "current"
    (if (approved and not(valid)) Set("SameCheckout") else Set())
      .union(if (approved and s.request == "stopped") Set("NoLateReply") else Set())
      .union(if (approved and s.request == "declined") Set("SingleDecision") else Set())
      .union(if (approved and s.request == "revised") Set("ExactRequest") else Set())
      .union(if (s.result == "blocked" and superseded) Set("NoForeignStop") else Set())
  }

  // 安全性が常に拒否するだけで成立していないことと、削除後も拒否・停止できること。
  pure def reachable(states: Set[State]): bool = and {
    states.exists(s => s.result == "accepted"),
    Set("deleted", "foreign", "copy").forall(place =>
      states.exists(s => s.checkout == place and s.result == "blocked") and
      Set("declined", "stopped", "revised").forall(reason =>
        states.exists(s => s.checkout == place and s.request == reason and s.result == "ignored"))),
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)

  pure def observe(operation: str, state: State): List[str] = {
    val visible = if (Set("accepted", "blocked").contains(state.result)) "none"
      else if (state.request == "current") "first"
      else if (state.request == "revised") "second" else "none"
    val decision = if (state.result == "accepted") "accept"
      else if (state.request == "declined") "decline" else "none"
    val execution = if (visible != "none") "waiting"
      else if (state.result == "blocked" or state.request == "stopped") "interrupted"
      else "completed"
    List(operation, state.result, visible, decision, execution)
  }

  pure def trace(operations: List[str]): List[List[str]] =
    operations.foldl({ state: initial, observations: List() }, (history, operation) => {
      val applicable = steps(history.state, "none").filter(step => step._1 == operation)
      val following = if (applicable.size() == 1) applicable.fold(history.state, (_, edge) => edge._2)
        else { ...history.state, result: "invalid" }
      { state: following, observations: history.observations.append(observe(operation, following)) }
    }).observations

  // 結果が確定する16通りを、Git の検査を待ってから変更する履歴として再生する。
  pure val replayCases = replacements.union(Set("original")).map(place =>
    requests.map(request => {
      val start = if (place == "original") List("begin") else List("begin", place)
      val resolution = if (request == "current") start else start.append(request)
      trace(resolution.append("finish"))
    })).flatten().fold(List(), (histories, history) => histories.append(history))

  var answer: State
  action init = {
    nondet initial = initialStates.oneOf()
    answer' = initial
  }
  action step = {
    nondet following = successors(answer, "none").oneOf()
    answer' = following
  }
  val safe = violations(answer) == Set()
}
