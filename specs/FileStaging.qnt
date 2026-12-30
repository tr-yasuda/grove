module FileStaging {
  import Exploration.* from "./Exploration"

  // 0 は不存在、1 は元の本文、2 は変更後の本文、3 は外部編集、4 と 5 は、1 と 2 に実行権を付けた版。
  type Confirmation = { operation: str, head: int, index: int, disk: int }
  type State = {
    confirmation: Confirmation, index: int, disk: int, other: int,
    headChanged: bool, active: bool, lockBusy: bool, phase: str,
    retained: bool, pending: bool, installedWitness: bool,
    indexChangedAfterPreview: bool, undoPreview: str,
    partialUndo: bool, undo: str, writes: int, failures: Set[str]
  }

  pure def initial(operation: str, headEntry: int, index: int, disk: int): State = {
    confirmation: { operation: operation, head: headEntry, index: index, disk: disk },
    index: index, disk: disk, other: 1, headChanged: false, active: true,
    lockBusy: false, phase: "preview", retained: false, pending: false,
    installedWitness: false, indexChangedAfterPreview: false,
    undoPreview: "none", partialUndo: true, undo: "prior", writes: 0,
    failures: Set()
  }
  pure def destination(s: State): int =
    if (s.confirmation.operation == "stage") s.confirmation.disk else s.confirmation.head

  pure def sameWorktree(s: State): bool =
    s.active and not(s.headChanged) and s.disk == s.confirmation.disk

  pure def refresh(s: State): State =
    if (s.phase == "preview" and sameWorktree(s) and s.index == s.confirmation.index)
      { ...s, indexChangedAfterPreview: false }
    else s

  pure def prepare(s: State, sameRequest: bool, fault: str): State = {
    val inProcess = s.phase == "preview"
    val current = sameWorktree(s) and s.index == s.confirmation.index and not(s.indexChangedAfterPreview)
    val allowed = inProcess and current and sameRequest and not(s.lockBusy)
    if (s.index == destination(s)) s
    else if (allowed or
      inProcess and current and not(s.lockBusy) and fault == "wrongRequest" or
      inProcess and current and sameRequest and fault == "ignoreLock" or
      inProcess and sameRequest and not(s.lockBusy) and fault == "stale" or
      s.phase == "expired" and current and sameRequest and not(s.lockBusy) and fault == "reuse" or
      s.phase == "undone" and current and sameRequest and not(s.lockBusy) and fault == "reuseAfterUndo") {
      ...s, phase: "prepared", pending: fault != "noJournal", retained: fault != "noRetention",
      partialUndo: s.partialUndo and fault != "lostPartial",
      failures: if (allowed) s.failures else s.failures.union(Set("Confirmation"))
    } else s
  }

  pure def publish(s: State, fault: str): State = {
    val current = sameWorktree(s)
    if (s.phase != "prepared") s
    else if (not(current) and fault != "uncheckedPublish") {
      ...s, phase: "expired", pending: false
    } else {
      ...s, phase: "installed", index: destination(s), installedWitness: true,
      writes: s.writes + 1,
      other: if (fault == "otherIndex") destination(s) else s.other,
      failures: s.failures
        .union(if (current) Set() else Set("Publish"))
        .union(if (s.pending and s.retained) Set() else Set("Recovery"))
        .union(if (fault == "otherIndex" and s.other != destination(s)) Set("OtherPath") else Set())
    }
  }

  pure def acknowledge(s: State): State =
    if (s.phase == "installed") { ...s, phase: "applied", pending: false, undo: "current" }
    else s

  pure def invalidateUndo(s: State): str =
    if (s.undoPreview == "none") "none" else "stale"

  pure def restart(s: State): State =
    if (s.phase == "preview") { ...s, phase: "expired" }
    else if (s.phase == "prepared" or s.phase == "installed") { ...s, phase: "recover" }
    else if (s.phase == "undoPrepared" or s.phase == "undoInstalled") { ...s, phase: "undoRecover" }
    else { ...s, undoPreview: invalidateUndo(s) }

  pure def reconcile(s: State, fault: str): State = {
    val sameDestination = s.index == destination(s)
    if (s.phase == "undoRecover") {
      if (s.installedWitness and s.index == s.confirmation.index)
        { ...s, phase: "undone", pending: false, undo: "none" }
      else { ...s, phase: "applied", pending: false }
    } else if (s.phase != "recover") s
    else if (s.pending and sameDestination and (s.installedWitness or fault == "trustContents")) {
      ...s, phase: "applied", pending: false, undo: "current",
      failures: if (s.installedWitness) s.failures else s.failures.union(Set("UnknownWrite"))
    } else { ...s, phase: "expired", pending: false }
  }

  pure def undoTargetMatches(s: State): bool =
    s.phase == "applied" and s.undo == "current" and sameWorktree(s) and s.index == destination(s)

  pure def previewUndo(s: State): State =
    if (undoTargetMatches(s)) { ...s, undoPreview: "current" } else s

  pure def recordUndo(s: State, sameRequest: bool, confirmed: bool, fault: str): State = {
    val targetMatches = undoTargetMatches(s) and sameRequest
    val confirmedCurrent = confirmed and s.undoPreview == "current"
    val allowed = targetMatches and confirmedCurrent
    if (s.phase != "applied" or s.undo != "current" or s.lockBusy or
      not(allowed) and
      not(confirmedCurrent and fault == "uncheckedUndo") and
      not(targetMatches and confirmed and s.undoPreview == "stale" and fault == "uncheckedUndoIndex") and
      not(targetMatches and not(confirmed) and fault == "noUndoConfirmation")) s
    else {
      ...s, phase: "undoPrepared", pending: true, installedWitness: false,
      failures: if (allowed) s.failures else s.failures.union(Set("Undo"))
    }
  }

  pure def publishUndo(s: State): State =
    if (s.phase != "undoPrepared") s
    else if (not(sameWorktree(s))) { ...s, phase: "applied", pending: false }
    else {
      ...s, phase: "undoInstalled", index: s.confirmation.index,
      installedWitness: true, writes: s.writes + 1
    }

  pure def acknowledgeUndo(s: State): State =
    if (s.phase == "undoInstalled") { ...s, phase: "undone", pending: false, undo: "none" }
    else s

  pure def confirmedUndo(s: State): State =
    acknowledgeUndo(publishUndo(recordUndo(previewUndo(s), true, true, "none")))

  pure def attemptUndo(s: State, confirmed: bool): State =
    acknowledgeUndo(publishUndo(recordUndo(s, true, confirmed, "none")))

  pure def indexHeld(s: State): bool = s.phase == "prepared" or s.phase == "undoPrepared"

  pure def external(s: State, change: str): State = {
    if (Set("index", "sameIndex", "other").contains(change) and not(indexHeld(s))) {
      ...s, index: if (change == "index") 3 else s.index,
      other: if (change == "other") 3 else s.other, installedWitness: false,
      indexChangedAfterPreview: true, undoPreview: invalidateUndo(s)
    } else if (change == "sameDestination" and s.phase == "recover") {
      ...s, index: destination(s), installedWitness: false
    } else if (change == "head") { ...s, headChanged: true }
    else if (change == "disk") { ...s, disk: 3 }
    else if (change == "mode") { ...s, disk: if (s.disk == 2) 5 else 4 }
    else if (change == "archive") { ...s, active: false }
    else if (change == "lock" and not(indexHeld(s))) { ...s, lockBusy: true }
    else if (change == "unlock") { ...s, lockBusy: false }
    else s
  }

  pure val disturbances = Set("index", "sameIndex", "sameDestination", "head", "disk", "mode", "archive", "lock", "other")

  pure def successors(s: State, fault: str, disturbance: str): Set[State] = Set(
    prepare(s, true, fault), prepare(s, false, fault), publish(s, fault), acknowledge(s), refresh(s),
    restart(s), reconcile(s, fault), previewUndo(s),
    recordUndo(s, true, false, fault), recordUndo(s, false, true, fault), recordUndo(s, true, true, fault),
    publishUndo(s), acknowledgeUndo(s),
    external(s, disturbance), if (disturbance == "lock") external(s, "unlock") else s,
  )

  pure def violations(s: State): Set[str] =
    s.failures
      .union(if (s.partialUndo) Set() else Set("PartialUndo"))
      .union(if (s.writes <= 2) Set() else Set("DuplicateWrite"))

  pure def check(fault: str, disturbance: str): ExplorationResult[State] =
    explore(Set(initial("stage", 1, 1, 2), initial("unstage", 1, 2, 1)),
      s => successors(s, fault, disturbance), violations, explorationLimit)

  pure val normal = disturbances.map(change => check("none", change))

  pure val summary = [
    normal.fold(0, (total, result) => total + result.seen.size()),
    normal.fold(0, (total, result) => total + result.generated),
    normal.fold(0, (depth, result) => if (depth > result.depth) depth else result.depth),
    normal.fold(0, (total, result) => total + result.frontier.size()),
    normal.fold(0, (total, result) => total + result.failures.size()),
  ]

  // 各操作の結果を、確認画面と Git から観測する版番号に変換する。
  pure def status(before: int, after: int): str =
    if (before == after) "none" else if (before == 0) "added"
    else if (after == 0) "deleted" else "modified"

  pure val versionNames = Map(0 -> "absent", 1 -> "original", 2 -> "edited",
    3 -> "external", 4 -> "originalExecutable", 5 -> "editedExecutable")

  pure def versions(name: str, s: State): List[str] = [
    name, s.confirmation.operation, status(s.confirmation.head, s.confirmation.index),
    status(s.confirmation.index, s.confirmation.disk), versionNames.get(s.confirmation.head),
    versionNames.get(s.confirmation.index), versionNames.get(s.confirmation.disk),
    versionNames.get(s.index), versionNames.get(s.disk), s.undo,
  ]

  pure def applied(s: State): State = acknowledge(publish(prepare(s, true, "none"), "none"))

  pure val tracked = initial("stage", 1, 1, 2)
  pure val stagedOnly = initial("unstage", 1, 2, 1)
  pure val mutationCases = [
    versions("modified", applied(tracked)),
    versions("added", applied(initial("stage", 0, 0, 2))),
    versions("deleted", applied(initial("stage", 1, 1, 0))),
    versions("undeleteIndex", applied(initial("unstage", 1, 0, 0))),
    versions("removeIndexAddition", applied(initial("unstage", 0, 2, 2))),
    versions("mode", applied(initial("stage", 1, 1, 4))),
    versions("modeUndo", confirmedUndo(applied(initial("stage", 1, 1, 4)))),
    versions("stagedOnly", applied(stagedOnly)),
    versions("restartUndo", confirmedUndo(restart(applied(stagedOnly)))),
    versions("reuseAfterUndo", applied(confirmedUndo(applied(tracked)))),
    versions("lostResponse", confirmedUndo(reconcile(restart(publish(prepare(stagedOnly, true, "none"), "none")), "none"))),
    versions("lostUndoResponse", reconcile(restart(publishUndo(recordUndo(previewUndo(applied(stagedOnly)), true, true, "none"))), "none")),
    versions("failedUndoInstall", reconcile(restart(recordUndo(previewUndo(applied(stagedOnly)), true, true, "none")), "none")),
  ]

  pure def attempts(name: str, s: State): List[str] = [
    name, versionNames.get(s.index), versionNames.get(s.disk), versionNames.get(s.other),
    s.undo, Map(0 -> "unwritten", 1 -> "written", 2 -> "restored").get(s.writes),
  ]

  pure val restagedSame = external(applied(tracked), "sameIndex")
  pure val undoPreviewInvalidated = external(previewUndo(applied(tracked)), "other")
  pure val undoPreviewExpired = restart(previewUndo(applied(tracked)))

  pure val refusalCases = [
    attempts("index", applied(external(tracked, "index"))),
    attempts("disk", applied(external(tracked, "disk"))),
    attempts("mode", applied(external(tracked, "mode"))),
    attempts("head", applied(external(tracked, "head"))),
    attempts("headDuringInstall", publish(external(prepare(tracked, true, "none"), "head"), "none")),
    attempts("lock", applied(external(tracked, "lock"))),
    attempts("archive", applied(external(tracked, "archive"))),
    attempts("otherSession", publish(prepare(tracked, false, "none"), "none")),
    attempts("oldConfirmation", applied(restart(tracked))),
    attempts("sameIndexAfterPreview", applied(external(tracked, "sameIndex"))),
    attempts("otherPathUnchanged", applied(refresh(applied(external(tracked, "other"))))),
    attempts("sameIndexBeforeUndo", confirmedUndo(restagedSame)),
    attempts("oldUndoConfirmation", confirmedUndo(attemptUndo(undoPreviewInvalidated, true))),
    attempts("oldUndoAfterRestart", confirmedUndo(attemptUndo(undoPreviewExpired, true))),
    attempts("missingUndoConfirmation", attemptUndo(applied(tracked), false)),
    attempts("restagedAfterApply", attemptUndo(external(previewUndo(applied(tracked)), "index"), true)),
    attempts("archiveBeforeUndo", attemptUndo(external(previewUndo(applied(tracked)), "archive"), true)),
    attempts("modeBeforeUndo", attemptUndo(external(previewUndo(applied(tracked)), "mode"), true)),
    attempts("failedInstall", reconcile(restart(prepare(tracked, true, "none")), "none")),
    attempts("externallyInstalled", reconcile(external(restart(prepare(tracked, true, "none")), "sameDestination"), "none")),
  ]
  pure val reached = and {
    check("none", "index").seen.contains(applied(tracked)),
    check("none", "index").seen.contains(confirmedUndo(applied(tracked))),
    check("none", "index").seen.contains(undoPreviewExpired),
    check("none", "sameIndex").seen.contains(confirmedUndo(restagedSame)),
    check("none", "other").seen.contains(confirmedUndo(undoPreviewInvalidated)),
    check("none", "head").seen.contains(external(prepare(tracked, true, "none"), "head")),
    check("none", "lock").seen.contains(external(tracked, "lock")),
    check("none", "sameDestination").seen.contains(
      reconcile(restart(publish(prepare(stagedOnly, true, "none"), "none")), "none")),
    check("none", "index").seen.contains(
      reconcile(restart(publishUndo(recordUndo(previewUndo(applied(stagedOnly)), true, true, "none"))), "none")),
    check("none", "sameDestination").seen.contains(
      reconcile(external(restart(prepare(tracked, true, "none")), "sameDestination"), "none")),
  }

}
