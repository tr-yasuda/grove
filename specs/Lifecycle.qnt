// One session. "answer" consumes the final pending request.
// Invalid or foreign replies do not transition the session.
module Lifecycle {
  pure val ready = 0
  pure val running = 1
  pure val waiting = 2
  pure val completed = 3
  pure val failed = 4
  pure val interrupted = 5

  pure val startTurn = 0
  pure val askUser = 1
  pure val answerUser = 2
  pure val completeTurn = 3
  pure val failTurn = 4
  pure val cancelTurn = 5
  pure val restartApp = 6
  pure val invalidReply = 7

  pure def active(s: int): bool = s == running or s == waiting
  pure def advance(s: int, op: int): int =
    if (op == startTurn and Set(ready, completed, failed, interrupted).contains(s)) running
    else if (op == askUser and s == running) waiting
    else if (op == answerUser and s == waiting) running
    else if (op == completeTurn and active(s)) completed
    else if (op == failTurn and active(s)) failed
    else if ((op == cancelTurn or op == restartApp) and active(s)) interrupted
    else s

  var phase: int
  var prev: int
  var event: int
  action init = all { phase' = ready, prev' = ready, event' = invalidReply }
  action step = {
    nondet op = startTurn.to(invalidReply).oneOf()
    all { prev' = phase, event' = op, phase' = advance(phase, op) }
  }
  val safe = and {
    phase.in(ready.to(interrupted)),
    event != restartApp or not(active(phase)),
    event != invalidReply or phase == prev,
    event != startTurn or not(active(prev)) or phase == prev,
    not(active(prev)) and event != startTurn implies phase == prev,
  }
}
