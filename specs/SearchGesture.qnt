// 2回目のShiftを離す直前までの割り込みと時間境界。
// 変換中のキーイベント自体は DOM の試験でも確認する。
module SearchGesture {
  import Exploration.* from "./Exploration"
  type State = { first: bool, gap: str, elapsed: int, opened: bool, armed: bool }
  pure val initialStates: Set[State] = Set(true,false).map(first =>
    { first: first, gap: "", elapsed: -2, opened: false, armed: first })
  pure val interruptions = Set("none","ime","blur","modified","other")
  pure val times = Set(-1,0,399,400,401)

  pure def successors(s: State, fault: str): Set[State] =
    if (s.gap == "") interruptions.map(gap =>
      { ...s, gap: gap, armed: s.first and (gap == "none" or fault == gap) })
    else if (s.elapsed == -2) times.map(delay =>
      { ...s, elapsed: delay, opened: s.armed and (delay >= 0 or fault == "reverse")
        and (delay < 400 or fault == "inclusive" and delay == 400) and fault != "disabled" })
    else Set(s)

  pure def violations(s: State): Set[str] = {
    val expected = s.first and s.gap == "none" and Set(0,399).contains(s.elapsed)
    if (s.opened == expected) Set() else Set("OnlyDoubleShift")
  }
  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)
  // JSONに変換できる同型の文字列リストに限定して出力する。
  pure val delayLabels = Map(-1 -> "-1", 0 -> "0", 399 -> "399", 400 -> "400", 401 -> "401")
  pure def gestures(states: Set[State]): List[List[str]] =
    states.filter(s => s.elapsed != -2).fold(List(), (cases, s) =>
      cases.append(List(if (s.first) "tap" else "idle", s.gap,
        delayLabels.get(s.elapsed), if (s.opened) "open" else "closed")))
}
