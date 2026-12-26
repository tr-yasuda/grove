module Provider {
  import Exploration.* from "./Exploration"
  type State = { chosen: str, stored: str, phase: str, auth: str, replaced: bool, sent: str }
  pure val initialStates = Set("codex", "claude").map(p =>
    {chosen:p, stored:p, phase:"new", auth:"unknown", replaced:false, sent:""})
  pure def successors(s: State, fault: str): Set[State] =
    if (s.phase == "new") Set({ ...s, phase:"ready" }, { ...s, phase:"ready",
      stored: if (fault == "forget") "codex" else s.stored })
    else if (s.phase == "ready") Set("subscription","api","unknown").map(a =>
      { ...s, phase:"checked", auth:a })
    else if (s.phase == "checked") Set(false, true).map(replaced =>
      { ...s, phase:"done", replaced:replaced,
      sent: if (replaced and fault != "staleCheckout") ""
            else if (s.stored == "codex" or s.auth == "subscription" or fault == "fallback") s.stored else "" })
    else Set(s)
  pure def violations(s: State): Set[str] =
    (if (s.sent != "" and s.sent != s.chosen) Set("WrongProvider") else Set())
      .union(if (s.sent == "claude" and s.auth != "subscription") Set("Billing") else Set())
      .union(if (s.sent != "" and s.replaced) Set("SameCheckout") else Set())
  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)
  pure def cases(states: Set[State]): List[List[str]] =
    states.filter(s => s.phase == "done" and not(s.replaced)).map(s => List(s.chosen,s.auth,s.sent)).fold(List(), (rows,row) => rows.append(row))
  pure def codexDispatch(states: Set[State]): List[List[bool]] =
    states.filter(s => s.phase == "done" and s.chosen == "codex")
      .map(s => List(s.replaced, s.sent == "codex"))
      .fold(List(), (rows,row) => rows.append(row))
}
