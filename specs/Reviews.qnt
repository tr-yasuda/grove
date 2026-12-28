// 2件のレビューは版1を対象とする。valid は両方のパス・行・側・抜粋の一致を表す。
module Reviews {
  import Exploration.* from "./Exploration"
  type State = {
    revision: int, valid: bool, delivery: List[str], stage: str,
    epoch: int, consent: int, online: bool, error: str
  }
  pure def rows(status: str): List[str] = [status, status]
  pure def initial(valid: bool): State = {
    revision: 1, valid: valid, delivery: rows("draft"), stage: "idle",
    epoch: 0, consent: 0, online: true, error: ""
  }
  pure val initialStates: Set[State] = Set(true, false).map(initial)

  // 再送では古い確認も候補に含め、送信直前に現在の試行番号と照合する。
  pure def begin(s: State): Set[State] =
    if (s.stage == "idle" and s.epoch < 2 and s.delivery != rows("sent")
        and s.revision == 1 and s.valid)
      0.to(s.epoch).map(confirmation => { ...s, stage: "checking", consent: confirmation })
    else Set()

  pure def cancel(s: State): Set[State] =
    if (s.stage == "checking") Set({ ...s, stage: "cancelled" })
    else if (s.stage == "sending") Set({ ...s, stage: "stopping" })
    else if (s.stage == "closing") Set({ ...s, stage: "done" })
    else Set()

  pure def dispatch(s: State, fault: str): Set[State] = {
    val canDispatch = and {
      s.stage == "checking" or (fault == "lateStart" and s.stage == "cancelled"),
      s.revision == 1 or fault == "stale",
      s.consent == s.epoch or fault == "unconfirmed",
    }
    val error = if (s.revision != 1) "stale"
      else if (s.stage != "checking") "cancelled"
      else if (s.consent != s.epoch) "replay"
      else ""
    if (canDispatch) Set({
      ...s, delivery: rows("sending"), stage: "sending", epoch: s.epoch + 1, error: error
    }) else Set()
  }

  pure def abort(s: State): Set[State] =
    if (Set("checking", "cancelled", "sending", "stopping").contains(s.stage))
      Set({ ...s, stage: "idle",
        delivery: if (s.delivery == rows("sending")) rows("uncertain") else s.delivery
      })
    else Set()

  // 停止要求の後でもプロバイダーから成功通知が届く可能性がある。
  pure def complete(s: State, fault: str): Set[State] =
    if (Set("sending", "stopping").contains(s.stage))
      Set({ ...s, stage: "closing",
        delivery: if (fault == "waitForExit") rows("sending")
          else if (fault == "splitCommit") ["sent", "sending"] else rows("sent")
      })
    else if (s.stage == "closing") Set({ ...s, stage: "done" })
    else Set()

  pure def recover(s: State, fault: str): State = {
    val interrupted = if (fault == "forget") "draft" else "uncertain"
    { ...s, online: true,
      stage: if (Set("closing", "done").contains(s.stage)) "done" else "idle",
      delivery: if (s.delivery == rows("sending")) rows(interrupted) else s.delivery
    }
  }

  pure def successors(s: State, fault: str): Set[State] = {
    val edited = { ...s, revision: 3 - s.revision }
    val crashed = { ...s, online: false, consent: 0 }
    if (not(s.online)) Set(recover(s, fault))
    else Set(edited, crashed).union(begin(s)).union(cancel(s))
      .union(dispatch(s, fault)).union(abort(s)).union(complete(s, fault))
  }

  pure def violations(s: State): Set[str] = {
    val atomicDelivery = and {
      Set("closing", "done").contains(s.stage).iff(s.delivery == rows("sent")),
      Set("sending", "stopping").contains(s.stage).iff(s.delivery == rows("sending")),
      s.delivery.nth(0) == s.delivery.nth(1),
      (s.epoch == 0).iff(s.delivery == rows("draft")),
      not(s.valid) implies s.epoch == 0,
    }
    (if (atomicDelivery) Set() else Set("AtomicDelivery"))
      .union(if (s.error == "stale") Set("ExactTarget") else Set())
      .union(if (s.error == "cancelled") Set("Cancellation") else Set())
      .union(if (s.error == "replay") Set("FreshConsent") else Set())
  }

  pure def check(fault: str): ExplorationResult[State] =
    explore(initialStates, s => successors(s, fault), violations, explorationLimit)

  pure def only(states: Set[State], fallback: State): State =
    if (states.size() == 1) states.fold(fallback, (_, state) => state)
    else { ...fallback, error: "missingTransition" }

  pure def dispatchResult(s: State): State =
    if (dispatch(s, "none") == Set()) only(abort(s), s)
    else only(dispatch(s, "none"), s)

  pure def restart(s: State): State = {
    val offline = only(successors(s, "none").filter(following => not(following.online)), s)
    only(successors(offline, "none"), offline)
  }

  type ReplayObservation = List[str]
  pure def recorded(scenario: str, before: State, after: State): ReplayObservation =
    List(scenario, after.delivery.nth(0), after.delivery.nth(1),
      if (after.epoch > before.epoch) "dispatched" else "notDispatched", after.error)

  pure val replayCases = {
    val draft = initial(true)
    val invalid = initial(false)
    val checked = only(begin(draft), draft)
    val edited = only(successors(checked, "none").filter(s => s.stage == "checking" and s.revision != checked.revision), checked)
    val cancelled = only(cancel(checked), checked)
    val sending = dispatchResult(checked)
    val interrupted = only(cancel(sending), sending)
    val uncertain = only(abort(sending), sending)
    val stale = only(begin(uncertain).filter(s => s.consent < uncertain.epoch), uncertain)
    val confirmed = only(begin(uncertain).filter(s => s.consent == uncertain.epoch), uncertain)
    val repeated = dispatchResult(confirmed)
    val completed = only(complete(repeated, "none"), repeated)
    List(
      recorded("invalidAnchor", invalid, if (begin(invalid) == Set()) invalid else { ...invalid, error: "invalidAnchorAllowed" }),
      recorded("changedTarget", draft, dispatchResult(edited)),
      recorded("cancelledBeforeSend", draft, dispatchResult(cancelled)),
      recorded("lost", draft, uncertain),
      recorded("reopenedUncertain", uncertain, restart(uncertain)),
      recorded("staleConsent", uncertain, dispatchResult(stale)),
      recorded("cancelledAfterSend", draft, only(abort(interrupted), interrupted)),
      recorded("completedBeforeExit", uncertain, completed),
      recorded("completedAfterExit", completed, only(complete(completed, "none"), completed)),
      recorded("crashBeforeCommit", sending, restart(sending)),
      recorded("crashAfterCommit", completed, restart(completed))
    )
  }

  var batch: State
  action init = {
    nondet initial = initialStates.oneOf()
    batch' = initial
  }
  action step = {
    nondet following = successors(batch, "none").oneOf()
    batch' = following
  }
  val safe = violations(batch) == Set()
}
