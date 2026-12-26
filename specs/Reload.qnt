// 保存受付直後に Undo が永続化され、同じファイルの初回読み込みがサービスに届く。
// レンダラーが保存中の手動再読み込みを拒否する経路は対象外。
// 保存失敗はディスク上の内容が更新される前に起きる。
// true は提出版、false は編集前の版。Undo 後の下書きは編集前と同じ。
module Reload {
  import Exploration.* from "./Exploration"
  type State = { write: str, disk: bool, requested: bool, read: bool, draft: bool }
  pure val initial: State = {
    write: "pending", disk: false, requested: false, read: false, draft: true
  }
  pure def successors(s: State, fault: str): Set[State] = {
    val completion = if (s.write == "pending") Set(
      { ...s, write: "saved", disk: true },
      { ...s, write: "failed" }) else Set()
    val reload = if (not(s.requested)) Set({ ...s, requested: true })
      else if (not(s.read) and (s.write != "pending" or fault == "overtake"))
        Set({ ...s, read: true, draft: s.disk and fault != "discard" })
      else Set()
    if (s.read and s.write != "pending") Set(s) else completion.union(reload)
  }
  pure def violations(s: State): Set[str] =
    (if (s.read and s.write == "pending") Set("ReadAfterSave") else Set())
      .union(if (s.disk and not(s.draft)) Set("PreserveUndo") else Set())
  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), s => successors(s, fault), violations, explorationLimit)

  pure val reloadScenarios: List[List[str]] = {
    val requested = { ...initial, requested: true }
    List("saved", "failed").foldl(List(), (scenarios, outcome) => {
      val completed = { ...initial, write: outcome, disk: outcome == "saved" }
      val ready = { ...completed, requested: true }
      val read = { ...ready, read: true, draft: completed.disk }
      val canRead = successors(ready, "none").contains(read)
      val requestBeforeCompletion = successors(initial, "none").contains(requested)
        and successors(requested, "none").contains(ready)
      val requestAfterCompletion = successors(initial, "none").contains(completed)
        and successors(completed, "none").contains(ready)
      val version = if (read.disk) "submitted" else "base"
      scenarios.concat(List(
        List(outcome, "request-before-completion", if (requestBeforeCompletion and canRead) version else "unreachable"),
        List(outcome, "request-after-completion", if (requestAfterCompletion and canRead) version else "unreachable")
      ))
    })
  }
}
