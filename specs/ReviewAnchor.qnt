// 変更前は「same, old」、変更後は「same, same」。どちらも末尾に改行なし。
// 2行目に付けた指摘の比較元と比較先は固定し、送信時に作業ツリー全体を再照合する。
module ReviewAnchor {
  import Exploration.* from "./Exploration"

  type State = {
    side: str, code: str, tree: str, moved: bool,
    stage: str, sentLine: int, sentBase: str
  }
  pure val sides = Set("old", "new")
  pure val excerpts = Set("old", "same")
  pure val initialStates: Set[State] = sides.map(side =>
    excerpts.map(code => {
      side: side, code: code, tree: "exact", moved: false,
      stage: "draft", sentLine: 0, sentBase: ""
    })
  ).flatten()

  pure def prepare(s: State, fault: str): State = {
    val lines = if (s.side == "old") ["same", "old"] else ["same", "same"]
    val matches = if (fault == "anyLine") lines.indices().exists(i => lines[i] == s.code)
      else lines[1] == s.code
    val current = s.tree == "exact"
      or (fault == "relocate" and s.tree == "deleted" and s.code == "same")
      or (fault == "fileOnly" and s.tree == "unrelated")
    val allowed = matches and current and not(fault == "rejectMove" and s.moved)
    { ...s, stage: if (allowed) "checked" else "rejected" }
  }

  pure def dispatch(s: State, fault: str): State =
    if (s.tree == "raced" and fault != "skipRecheck") { ...s, stage: "rejected" }
    else { ...s, stage: "sent", sentLine: if (s.tree == "deleted") 1 else 2,
      sentBase: if (fault == "followTip" and s.moved) "tip" else "pinned" }

  pure def successors(s: State, fault: str): Set[State] =
    if (s.stage == "draft") {
      val move = if (s.moved) Set() else Set({ ...s, moved: true })
      val edits = if (s.tree == "exact")
        Set("deleted", "unrelated").map(tree => { ...s, tree: tree }) else Set()
      move.union(edits).union(Set(prepare(s, fault)))
    } else if (s.stage == "checked") {
      // 事前検査後、エージェントの準備中に別ファイルが変わる場合を含める。
      val race = if (s.tree == "exact") Set({ ...s, tree: "raced" }) else Set()
      race.union(Set(dispatch(s, fault)))
    } else Set(s)

  pure def violations(s: State): Set[str] = {
    val sent = s.stage == "sent"
    val exactQuote = (s.side == "old" and s.code == "old") or
      (s.side == "new" and s.code == "same")
    (if (sent and not(exactQuote)) Set("ExactExcerpt") else Set())
      .union(if (sent and s.sentLine != 2) Set("FixedLine") else Set())
      .union(if (sent and s.sentBase != "pinned") Set("PinnedBase") else Set())
      .union(if (sent and s.tree != "exact") Set("ExactTree") else Set())
      .union(if (s.stage == "rejected" and exactQuote and s.tree == "exact")
        Set("AcceptPinned") else Set())
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)

  // 送信した場合の行番号と比較元も実際の依頼本文と比較する。
  pure def anchorCases(states: Set[State]): List[List[str]] =
    states.filter(s => Set("sent", "rejected").contains(s.stage)).fold(List(), (cases, s) =>
      cases.append(List(s.side, s.code, s.tree, if (s.moved) "moved" else "fixed",
        s.stage, if (s.sentLine == 2) "2" else "0", s.sentBase)))

  var review: State
  action init = {
    nondet initial = initialStates.oneOf()
    review' = initial
  }
  action step = {
    nondet following = successors(review, "none").oneOf()
    review' = following
  }
  val safe = violations(review) == Set()
}
