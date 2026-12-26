// 一覧の一行。0=計測中、1=成功、2=失敗。
// 操作は 0=再計測、1=成功、2=失敗、3=前回の応答、4=別の行の応答。
module Worktree {
  pure def advance(state:int, op:int):int =
    if (op == 0) 0
    else if (state == 0 and op.in(Set(1,2))) op
    else state

  var phase: int
  var prior: int
  var operation: int
  action init = all { phase' = 0, prior' = 0, operation' = 0 }
  action step = {
    nondet op = 0.to(4).oneOf()
    all { prior' = phase, operation' = op, phase' = advance(phase, op) }
  }
  val safe = and {
    phase.in(0.to(2)),
    operation == 0 implies phase == 0,
    operation >= 3 implies phase == prior,
    prior != 0 and operation != 0 implies phase == prior,
    prior == 0 and operation.in(Set(1,2)) implies phase == operation,
  }
}
