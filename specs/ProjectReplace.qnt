// 2 ファイルの置換と明示的な復元。0 は検索時の版、1 は今回の
// 置換結果、2 は外部で変わった版（同じ本文の別ファイルを含む）、3 は復元結果。
module ProjectReplace {
  import Exploration.* from "./Exploration"

  pure val paths = Set(0, 1)
  type State = {
    files: int -> int, preview: bool, journal: bool, active: bool, staged: bool,
    nextFile: int, writes: Set[int], restored: Set[int], dirty: Set[int],
    authorized: bool, prior: bool, failures: Set[str]
  }
  pure val initial: State = {
    files: Map(0 -> 0, 1 -> 0), preview: false, journal: false, active: false,
    staged: false, nextFile: 0, writes: Set(), restored: Set(), dirty: Set(),
    authorized: true, prior: true, failures: Set()
  }

  pure def submit(s: State, confirmed: bool, fault: str): State = {
    val allowed = confirmed and s.authorized and s.dirty == Set() and
      paths.forall(path => s.files.get(path) == 0)
    if (not(s.preview) or not(allowed) and fault != "uncheckedSubmit") s
    else { ...s, journal: fault != "noJournal", active: true, preview: false,
      prior: s.prior and fault != "discardPrior",
      failures: if (allowed) s.failures else s.failures.union(Set("Submit")) }
  }
  pure def renameFile(s: State, fault: str): State = {
    val path = s.nextFile
    val allowed = s.authorized and s.files.get(path) == 0
    if (not(s.active and s.staged)) s
    else if (not(allowed) and fault != "uncheckedRename") {
      ...s, active: false, staged: false
    } else {
      ...s, files: s.files.set(path, 1), writes: s.writes.union(Set(path)),
      nextFile: path + 1, staged: false, active: path == 0,
      failures: if (allowed) s.failures else s.failures.union(Set("Rename"))
    }
  }
  pure def restore(s: State, path: int, confirmed: bool, fault: str): State = {
    val allowed = confirmed and s.authorized and s.files.get(path) == 1 and
      not(s.dirty.contains(path))
    if (s.active or not(s.journal) or not(s.writes.contains(path)) or
      not(allowed) and fault != "uncheckedRestore") s
    else {
      ...s, files: s.files.set(path, 3), restored: s.restored.union(Set(path)),
      failures: if (allowed) s.failures else s.failures.union(Set("Restore"))
    }
  }
  pure def successors(s: State, fault: str): Set[State] = {
    val inputs = paths.map(path => Set(
      { ...s, files: s.files.set(path, 2) },
      { ...s, dirty: s.dirty.union(Set(path)) },
      restore(s, path, true, fault),
      restore(s, path, false, fault)
    )).flatten()
    val preview = if (not(s.active) and s.authorized and
      paths.forall(path => s.files.get(path) == 0)) { ...s, preview: true } else s
    val stage = if (s.active) { ...s, staged: true } else s
    inputs.union(Set(
      preview, submit(s, true, fault), submit(s, false, fault), stage,
      renameFile(s, fault),
      { ...s, preview: false, active: false, staged: false },
      { ...s, authorized: false, preview: false },
      { ...s, dirty: Set() }
    ))
  }
  pure def violations(s: State): Set[str] =
    s.failures
      .union(if (not(s.prior) and s.writes == Set()) Set("Prior") else Set())
      .union(if (s.writes != Set() and not(s.journal)) Set("Journal") else Set())
      .union(if (s.restored.subseteq(s.writes) and
        (s.writes.contains(1) implies s.writes.contains(0))) Set() else Set("Order"))
  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), s => successors(s, fault), violations, explorationLimit)

  pure def summary(fault: str): List[int] = {
    val result = check(fault)
    [result.seen.size(), result.generated, result.depth, result.frontier.size(),
      result.failures.size()]
  }
  pure def recoveryCase(name: str, state: State): List[str] = {
    val stateLabels = Map(0 -> "unchanged", 1 -> "applied", 2 -> "changed", 3 -> "restored")
    [name, stateLabels.get(state.files.get(0)), stateLabels.get(state.files.get(1))]
  }

  pure def testCases: List[List[str]] = {
    val reviewed = { ...initial, preview: true }
    val begin = submit(reviewed, true, "none")
    val first = renameFile({ ...begin, staged: true }, "none")
    val both = renameFile({ ...first, staged: true }, "none")
    val interrupted = { ...first, active: false }
    val changed = { ...first, files: first.files.set(1, 2) }
    val failed = renameFile({ ...changed, staged: true }, "none")
    val recovered = restore(failed, 0, true, "none")
    val states = check("none").seen
    if (states.contains(begin) and states.contains(both) and
      states.contains(interrupted) and states.contains(failed) and states.contains(recovered))
      [recoveryCase("normal", both), recoveryCase("interrupt", interrupted),
       recoveryCase("external", failed), recoveryCase("restore", recovered)]
    else []
  }
}
