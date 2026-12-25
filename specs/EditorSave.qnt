module EditorSave {
  import Exploration.* from "./Exploration"
  // 1回の保存と、容量回復後の明示的な再試行。版は内容の同値類。
  type State = {
    stage: str, disk: str, buffer: str, observed: str,
    receipt: str, dirty: bool, retried: bool, manual: bool
  }
  pure val initial: State = {
    stage: "pending", disk: "base", buffer: "submitted", observed: "unknown",
    receipt: "none", dirty: true, retried: false, manual: false
  }

  pure def classify(observed: str): str =
    if (observed == "base") "unchanged"
    else if (observed == "submitted") "matched"
    else "uncertain"

  pure def successors(s: State, fault: str): Set[State] = {
    val edit = Set("base", "submitted", "later").map(content =>
      { ...s, buffer: content, dirty: true })
    if (s.stage == "pending")
      edit.union(Set({ ...s, stage: "done", disk: "submitted", receipt: "ok",
        dirty: s.buffer != "submitted" })).union(
        Set("base", "submitted", "external").map(content =>
          { ...s, stage: "lost", disk: content }))
    else if (s.stage == "lost")
      edit.union(Set(s.disk, "unknown").map(observed => {
        val receipt = if (fault == "blind" and observed == "unknown") "unchanged"
                      else classify(observed)
        val clean = if (receipt == "matched") s.buffer == "submitted"
                    else receipt == "unchanged" and s.buffer == "base"
        { ...s, stage: "done", observed: observed, receipt: receipt,
          dirty: if (fault == "forgetUndo" and receipt == "matched") false else not(clean) }
      }))
    else if (s.receipt == "unchanged" and not(s.retried) and s.buffer == "submitted")
      Set(s, { ...initial, retried: true, manual: fault != "autoRetry" })
    else Set(s)
  }

  pure def violations(s: State): Set[str] = {
    val protected = s.dirty or (s.stage == "done" and s.disk == s.buffer)
    val evidence = s.receipt != "unchanged" or s.observed == "base"
    (if (protected) Set() else Set("NoLostEdit"))
      .union(if (evidence) Set() else Set("ReadBackRequired"))
      .union(if (s.retried and not(s.manual)) Set("ExplicitRetry") else Set())
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), s => successors(s, fault), violations, explorationLimit)

  pure def observations(states: Set[State]): List[List[str]] =
    states.filter(s => s.stage == "done" and s.receipt != "ok")
      .map(s => List(s.observed, s.receipt))
      .fold(List(), (cases, observation) => cases.append(observation))
}
