// One session id after a setup attempt. Ownership is checked again at recovery.
// A rejected recovery is a stutter. Forgetting never edits Git.
module Registration {
  pure val absent = 0
  pure val pending = 1
  pure val registered = 2

  pure val recoverOwned = 0
  pure val recoverForeign = 1
  pure val rollback = 2
  pure val forget = 3
  pure val restart = 4

  pure def transition(state: int, op: int): int =
    if (state == pending and op == recoverOwned) registered
    else if (state == pending and op == forget) absent
    else state

  var phase: int
  var previous: int
  var operation: int
  action init = all { phase' = pending, previous' = pending, operation' = restart }
  action step = {
    nondet op = recoverOwned.to(restart).oneOf()
    all { previous' = phase, operation' = op, phase' = transition(phase, op) }
  }
  val safe = and {
    phase.in(absent.to(registered)),
    previous != pending implies phase == previous,
    Set(recoverForeign, rollback, restart).contains(operation) implies phase == previous,
    previous != registered and phase == registered implies operation == recoverOwned,
  }
}
