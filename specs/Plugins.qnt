module Plugins {
  // 0=未導入、1=初版、2=更新版。操作 0/1 は承認済みの導入/更新。
  type State = { version: int, previous: int, a: bool, b: bool }
  pure val empty = { version: 0, previous: 0, a: false, b: false }
  pure def advance(s: State, op: int): State =
    if (op == 0 and s.version == 0) { version: 1, previous: 0, a: true, b: true }
    else if (s.version == 0) s
    else if (op == 1 and s.version != 2) s.with("version", 2).with("previous", s.version)
    else if (op == 2) s.with("a", not(s.a))
    else if (op == 3 and s.previous != 0) s.with("version", s.previous).with("previous", s.version)
    else if (op == 4) empty
    else s
  var current: State
  var before: State
  var event: int
  action init = all {current' = empty, before' = empty, event' = 5}
  action step = {
    nondet op = 0.to(5).oneOf()
    all {current' = advance(current, op), before' = current, event' = op}
  }
  val safe = and {
    current.version != 0 or current == empty,
    current.previous == 0 or current.previous != current.version,
    event != 1 or before.version != 2 or before == current,
    event != 3 or before.previous == 0 or current.version == before.previous,
    event != 2 or before.b == current.b,
    event != 5 or before == current,
    not(Set(1,3).contains(event)) or (current.a == before.a and current.b == before.b)
  }
}
