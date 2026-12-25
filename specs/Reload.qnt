// 保存受付直後に Undo が永続化され、同じファイルを開き直す。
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
    if (s.disk and not(s.draft)) Set("PreserveUndo") else Set()
  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), s => successors(s, fault), violations, explorationLimit)
}
