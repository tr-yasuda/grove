// 同じ相対パスを編集中の二つのセッション。両方の承認待ち中に
// 永続化済みの各下書きが任意の組み合わせで存在し、主プロセスが落ちる。
// 未反映の打鍵、電源断やディスク障害はこのモデルの対象外。
module Recovery {
  import Exploration.* from "./Exploration"

  type Draft = (int, str)
  type State = {
    stage: str, selected: int, active: int, saved: Set[Draft],
    visible: Set[Draft], pending: Set[int], accepted: Set[int],
    interrupted: Set[int], sent: Set[Draft]
  }
  pure val sessions = Set(0, 1)
  pure val kinds = Set("prompt", "review", "editor")
  pure def drafts(owner: int): Set[Draft] = kinds.map(kind => (owner, kind))
  pure val allDrafts = drafts(0).union(drafts(1))

  pure val initialStates: Set[State] = sessions.map(owner => {
    stage: "waiting", selected: owner, active: owner, saved: Set(),
    visible: Set(), pending: sessions, accepted: Set(), interrupted: Set(), sent: Set()
  })

  pure def load(s: State, owner: int, fault: str): Set[Draft] = {
    val source = if (fault == "foreign") 1 - owner else owner
    s.saved.filter(draft => draft._1 == source and draft._2 != fault)
  }

  pure def successors(s: State, fault: str): Set[State] = {
    if (s.stage == "waiting") {
      val persist = allDrafts.exclude(s.saved).map(draft => {
        ...s, saved: s.saved.union(Set(draft)),
        visible: if (draft._1 == s.active) s.visible.union(Set(draft)) else s.visible
      })
      persist.union(Set({ ...s, stage: "offline", active: -1, visible: Set(), pending: Set() }))
    } else if (s.stage == "offline") {
      val owner = if (fault == "wrongSelection") 0 else s.selected
      Set({ ...s, stage: "restored", active: owner, visible: load(s, owner, fault),
        pending: if (fault == "revive") sessions else Set(),
        interrupted: if (fault == "skip") Set(owner) else sessions,
        sent: if (fault == "autoSubmit") s.saved.filter(draft => draft._2 == "review") else Set()
      })
    } else if (s.stage == "restored") {
      // 以前表示された承認を、選択中・非選択側のどちらからも再試行する。
      sessions.map(ticket => { ...s, stage: "retried",
        accepted: if (s.pending.contains(ticket) or fault == "replay") Set(ticket) else Set()
      })
    } else {
      val other = 1 - s.active
      Set({ ...s, stage: "switched", active: other,
        visible: if (fault == "sticky") s.visible else load(s, other, fault) })
    }
  }

  pure def violations(s: State): Set[str] = {
    val onlineAgain = Set("restored", "retried", "switched").contains(s.stage)
    val invalidSelection = Set("restored", "retried").contains(s.stage) and s.active != s.selected
    val expected = s.saved.intersect(drafts(s.active))
    (if (invalidSelection) Set("RestoreSelection") else Set())
      .union(if (not(s.visible.subseteq(drafts(s.active)))) Set("SessionIsolation") else Set())
      .union(if (s.visible != expected) Set("ExactDrafts") else Set())
      .union(if (onlineAgain and s.interrupted != sessions) Set("InterruptBoth") else Set())
      .union(if (s.stage != "waiting" and s.pending != Set()) Set("ExpireApprovals") else Set())
      .union(if (s.accepted != Set()) Set("RejectOldReplies") else Set())
      .union(if (s.sent != Set()) Set("NoImplicitSubmission") else Set())
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)

  // 双方に全種類の下書きが揃った状態からの復旧、再回答拒否、切り替えを確認。
  pure def covered(states: Set[State]): bool =
    sessions.forall(owner => Set("restored", "retried", "switched").forall(stage =>
      states.exists(s => s.stage == stage and s.selected == owner and s.saved == allDrafts and
        s.active == (if (stage == "switched") 1 - owner else owner) and
        s.visible == drafts(s.active) and s.accepted == Set())))

  type NativeObservation = List[List[bool]]
  pure def observations(states: Set[State]): List[NativeObservation] =
    states.fold(List(), (rows, s) =>
      rows.append(List(List(s.active == 1),
        List("prompt", "review", "editor").foldl(List(), (visible, kind) => visible.append(s.visible.contains((s.active, kind)))),
        List(s.interrupted.contains(0), s.interrupted.contains(1)),
        List(s.pending.contains(0), s.pending.contains(1)),
        List(s.accepted.contains(0), s.accepted.contains(1)),
        List(s.sent.contains((0, "review")), s.sent.contains((1, "review"))))))

  pure def nativeCases(states: Set[State]): List[List[NativeObservation]] = {
    val ready = states.filter(s => s.selected == 1 and s.saved == allDrafts and s.stage == "waiting")
    val offline = ready.map(s => successors(s, "none")).flatten()
    val restored = offline.map(s => successors(s, "none")).flatten()
    val retried = restored.map(s => successors(s, "none")).flatten()
    val switched = retried.map(s => successors(s, "none")).flatten()
    List(observations(restored), observations(retried), observations(switched))
  }

  var recovery: State
  action init = {
    nondet initial = initialStates.oneOf()
    recovery' = initial
  }
  action step = {
    nondet following = successors(recovery, "none").oneOf()
    recovery' = following
  }
  val safe = violations(recovery) == Set()
}
