module KubernetesPods {
  import Exploration.* from "./Exploration"

  type Phase = Idle | Confirming | Reading | Revoked | Finished
  type Event = Start | Approve | Reject | Cancel | Expire | Archive | Finish

  pure def advance(phase: Phase, event: Event, sameRequest: bool): Phase =
    match event {
      | Start => if (phase == Idle or phase == Finished) Confirming else phase
      | Approve => if (phase == Confirming and sameRequest) Reading else phase
      | Reject => if (phase == Confirming and sameRequest) Finished else phase
      | Cancel => if (phase.in(Set(Confirming, Reading)) and sameRequest) Revoked else phase
      | Expire => if (phase.in(Set(Confirming, Reading))) Revoked else phase
      | Archive => if (phase.in(Set(Confirming, Reading))) Revoked else phase
      | Finish => if (sameRequest and (phase == Revoked or phase == Reading)) Finished else phase
    }

  type State = { phase: Phase, sentWithoutApproval: bool, shownWithoutIdentity: bool }
  pure val initial: State = { phase: Idle, sentWithoutApproval: false, shownWithoutIdentity: false }
  pure def stepState(s: State, event: Event, sameRequest: bool, samePod: bool, fault: str): State = {
    val following = advance(s.phase, event, sameRequest or fault == "foreign")
    val send = following == Reading and s.phase != Reading or
      (fault == "lateApproval" and event == Approve and s.phase == Revoked)
    val show = event == Finish and sameRequest and
      (s.phase == Reading or (fault == "lateResult" and s.phase == Revoked)) and
      (samePod or fault == "replacedPod")
    {
      phase: following,
      sentWithoutApproval: s.sentWithoutApproval or (send and not(s.phase == Confirming and sameRequest)),
      shownWithoutIdentity: s.shownWithoutIdentity or (show and not(s.phase == Reading and sameRequest and samePod)),
    }
  }
  pure def successors(s: State, fault: str): Set[State] =
    Set(Start, Approve, Reject, Cancel, Expire, Archive, Finish).fold(Set(), (result, event) =>
      result.union(Set(false, true).fold(Set(), (steps, sameRequest) =>
        steps.union(Set(false, true).map(samePod => stepState(s, event, sameRequest, samePod, fault))))))

  pure def violations(s: State): Set[str] =
    (if (s.sentWithoutApproval) Set("ApprovedRequestOnly") else Set())
      .union(if (s.shownWithoutIdentity) Set("CurrentPodOnly") else Set())
  pure def check(fault: str): ExplorationResult[State] =
    explore(Set(initial), s => successors(s, fault), violations, explorationLimit)

  pure def endResult(events: List[Event], sameCancel: bool, samePod: bool): bool = {
    val atFinish = events.foldl(Idle, (phase, event) =>
      advance(phase, event, event != Cancel or sameCancel))
    atFinish == Reading and samePod
  }
  pure val replayCases = List(
    List("approved", if (endResult(List(Start, Approve), true, true)) "success" else "cancelled"),
    List("cancelThenApprove", if (endResult(List(Start, Cancel, Approve), true, true)) "success" else "cancelled"),
    List("foreignCancel", if (endResult(List(Start, Cancel, Approve), false, true)) "success" else "cancelled"),
    List("cancelWhileReading", if (endResult(List(Start, Approve, Cancel), true, true)) "success" else "cancelled"),
    List("replacement", if (endResult(List(Start, Approve), true, false)) "success" else "changed"),
  )
}
