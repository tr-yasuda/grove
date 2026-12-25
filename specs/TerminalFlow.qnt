module TerminalFlow {
  import Exploration.* from "./Exploration"
  // 各PTYの送信可能量を半ウィンドウ単位で表す。2で停止。
  type State = { a: int, b: int, error: str }
  pure val initial: State = {a:0,b:0,error:""}
  pure val sessions = Set(0,1)
  pure val receiveOutput = 0
  pure val confirmCurrent = 1
  pure val confirmExpired = 2
  pure val confirmForeign = 3
  pure val replaceRenderer = 4
  pure val reattachRenderer = 5
  pure val operations = receiveOutput.to(reattachRenderer)
  pure def allowed(used:int, op:int):bool =
    (op != receiveOutput or used < 2) and (op != confirmCurrent or used == 2)
  pure def applyOp(s:State, owner:int, op:int, fault:str):State = {
    val used = if (owner == 0) s.a else s.b
    val foreign = if (owner == 0) s.b else s.a
    val resets = or {
      op == confirmCurrent, op == replaceRenderer and fault != "stuck",
      op == confirmExpired and fault == "stale", op == confirmForeign and fault == "foreign",
      op == reattachRenderer and fault == "reattach"
    }
    val after = if (op == receiveOutput) used + 1 else if (resets) 0 else used
    val other = if (fault == "cross" and op == replaceRenderer) 0 else foreign
    val error = if (other != foreign) "Independent"
      else if (op == replaceRenderer and after != 0) "Reconnect"
      else if (Set(confirmExpired,confirmForeign,reattachRenderer).contains(op) and used != after) "CurrentReceipt"
      else ""
    {a: if (owner == 0) after else other, b: if (owner == 0) other else after, error:error}
  }
  pure def enabledOps(s:State, owner:int):Set[int] =
    operations.filter(op => allowed(if (owner == 0) s.a else s.b, op))
  pure def successors(s:State, fault:str):Set[State] =
    sessions.map(owner => enabledOps(s, owner).map(op => applyOp(s,owner,op,fault))).flatten()
  pure def check(fault:str):ExplorationResult[State] =
    explore(Set(initial), s => successors(s,fault),
      s => if (s.error == "") Set() else Set(s.error), explorationLimit)
  pure def transitions(states:Set[State]):List[List[int]] =
    states.map(s => sessions.map(owner => enabledOps(s,owner).map(op => {
      val after = applyOp(s,owner,op,"none")
      List(s.a,s.b,owner,op,after.a,after.b)
    })).flatten()).flatten().fold(List(), (cases, row) => cases.append(row))
}
