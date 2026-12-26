// 1セッションの操作。外部での適用と応答受信は別の事象。
module GitHubDelivery {
  import Exploration.* from "./Exploration"
  type State = { phase:str, changed:bool, applied:bool, duplicate:bool, stale:bool }
  pure val startState = {phase:"ready", changed:false, applied:false, duplicate:false, stale:false}
  pure def successors(s:State, fault:str):Set[State] = {
    val refresh = { ...s, changed:true }
    val send = { ...s, phase:"sending", stale:s.changed, duplicate:s.applied }
    val crash = { ...s, phase:"unknown" }
    if (s.phase == "ready") Set(refresh, { ...s, phase:"checking" })
    else if (s.phase == "checking") Set(refresh, crash,
      if (s.changed and fault != "skip") startState else send)
    else if (s.phase == "sending") Set(refresh, crash, { ...s, applied:true },
      if (s.applied) { ...s, phase:"awaitingUI" } else s)
    else if (s.phase == "awaitingUI") Set(crash, { ...s, phase:"done" },
      if (fault == "earlyClear") send else s)
    else if (s.phase == "unknown") Set(startState,
      if (fault == "retry" and s.applied) send else s)
    else Set(s)
  }
  pure def violations(s:State): Set[str] =
    (if (s.duplicate) Set("NoReplay") else Set()).union(
      if (s.stale) Set("Revalidate") else Set())
  pure def check(fault:str):ExplorationResult[State] =
    explore(Set(startState), s => successors(s,fault), violations, explorationLimit)
  pure val recoveryCases = Set(false,true).map(applied =>
    Set(false,true).map(same => List(applied,same,applied and same)))
    .flatten().fold(List(), (cases,row) => cases.append(row))
  pure def decisions(states:Set[State]):List[List[bool]] =
    states.map(s => List(s.phase == "checking" or s.phase == "sending",
      s.phase == "unknown" or s.phase == "awaitingUI", s.phase == "ready" or s.phase == "done"))
    .fold(List(), (cases,row) => cases.append(row))
}
