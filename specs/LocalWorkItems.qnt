module LocalWorkItems {
  import Exploration.* from "./Exploration"

  type State = {
    exists: bool,
    links: Set[int],
    done: bool,
    version: int,
    receipts: Set[int],
    failed: bool,
  }
  type Step = { state: State, outcome: int }

  pure val initial: State = {
    exists: false, links: Set(), done: false, version: 0,
    receipts: Set(), failed: false,
  }
  // 1 は作成と最初の参照、2 は追加、3 は完了、4 は再開。
  // 5 は以前の表示からの完了、6 と 7 は SQL の途中失敗、8 は応答だけの消失。
  pure val operations = 1.to(8)
  pure def advance(s: State, op: int, fault: str): Step = {
    val recorded = s.receipts.contains(op)
    val updated = if (op == 1) { ...s, exists: true, links: Set(1) }
      else if (op == 2 or op == 7) { ...s, links: s.links.union(Set(2)) }
      else if (op == 4) { ...s, done: false, version: s.version + 1 }
      else { ...s, done: true, version: s.version + 1 }
    if (op == 8) { state: s, outcome: 0 }
    else if (recorded) {
      state: if (fault == "replay" and op == 3) updated else s,
      outcome: 1,
    }
    else if (op == 6 or op == 7) {
      state: if (fault == "split") { ...updated, failed: true } else s,
      outcome: 0,
    }
    else if ((op == 3 or op == 5) and s.version != 0)
      { state: s, outcome: 2 }
    else if (op == 2 and s.done)
      { state: s, outcome: 3 }
    else if ((op != 1 and not(s.exists)) or (op == 4 and s.version != 1))
      { state: s, outcome: 0 }
    else { state: { ...updated, receipts: s.receipts.union(Set(op)) }, outcome: 1 }
  }

  pure def violations(s: State): Set[str] =
    (if (s.failed or s.exists != s.links.contains(1)) Set("AtomicSave") else Set())
      .union(if (s.version > 2 or (s.version == 2 and s.done))
        Set("RetryKeepsLatestStatus") else Set())

  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), s => operations.map(op => advance(s, op, fault).state),
      violations, explorationLimit)

  pure val traces = [
    [6, 1, 7, 2, 8, 2],
    [1, 8, 1, 3, 2, 4, 8, 3, 5, 2],
    [1, 2, 3, 4, 5, 2],
  ]
  pure def replay(operations: List[int]): List[List[int]] =
    operations.foldl({ state: initial, rows: List() }, (trace, op) => {
      val step = advance(trace.state, op, "none")
      val s = step.state
      val row = [op, step.outcome, if (s.exists) 1 else 0, s.links.size(),
        if (s.done) 1 else 0, s.version]
      { state: s, rows: trace.rows.append(row) }
    }).rows

  pure val replayCases = traces.foldl(List(), (rows, trace) => rows.append(replay(trace)))
}
