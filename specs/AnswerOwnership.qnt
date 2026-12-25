// TurnCoordinator.api.answer が 1 件の許可を確認している間の競合。
// checkout は Git の所有者確認とルートディレクトリの同一性を抽象化する。
// 確認完了は最後の観測値を使う。観測後の外部プロセスの操作は保証しない。
module AnswerOwnership {
  import Exploration.* from "./Exploration"
  type State = {
    checkout: str, request: str, checking: bool, result: str
  }
  pure val initialStates: Set[State] = Set({
    checkout: "original", request: "current", checking: false, result: "pending"
  })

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

  pure def successors(s: State, fault: str): Set[State] = {
    val stop = { ...s, request: "stopped" }
    val decline = { ...s, request: "declined" }
    val revise = { ...s, request: "revised" }
    val begin = { ...s, checking: true }
    val changed = Set("deleted", "foreign", "copy").map(place => { ...s, checkout: place })
    if (s.result != "pending") Set(s)
    else if (s.request != "current")
      if (s.checking) Set(finish(s, fault)) else Set(s)
    else changed.union(Set(stop, decline, revise, if (s.checking) finish(s, fault) else begin))
  }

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
