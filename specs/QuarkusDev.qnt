module QuarkusDev {
  pure def advance(phase: str, event: str, current: bool, verified: bool): str =
    if (not(current)) phase
    else if (event == "reserve" and phase == "stopped") "starting"
    else if (event == "reset" and phase == "starting") "stopping"
    else if (event == "spawn" and phase == "starting" and verified) "running"
    else if (event == "stop" and phase != "stopped") "stopping"
    else if (event == "clean" and verified) "stopped"
    else phase

  type Session = {
    phase: str, approval: int, request: int, preparing: bool, archived: bool, generation: int
  }
  var sessions: int -> Session
  val empty = {
    phase: "stopped", approval: 0, request: 0, preparing: false, archived: false, generation: 0
  }

  action init = { sessions' = Map(1 -> empty, 2 -> empty) }

  action operate(id: int, event: str, epoch: int, verified: bool): bool = {
    val session = sessions.get(id)
    val reviewable = session.phase == "stopped" and not(session.archived)
    val hasApproval = session.approval > 0 and session.approval == epoch
    sessions' = sessions.set(id,
      if (event == "review" and reviewable)
        { ...session, request: session.request + 1, preparing: true, approval: 0 }
      else if (event == "ready" and session.preparing and session.request == epoch)
        { ...session, preparing: false, approval: epoch }
      else if (event == "reset")
        { ...session, phase: advance(session.phase, "reset", true, true), preparing: false, approval: 0 }
      else if (event == "cancel" and hasApproval)
        { ...session, preparing: false, approval: 0 }
      else if (event == "archive" and session.phase == "stopped")
        { ...session, archived: true, preparing: false, approval: 0 }
      else if (event == "reserve")
        if (hasApproval and reviewable)
          { ...session, phase: advance(session.phase, event, true, true),
            generation: session.generation + 1, approval: 0 }
        else session
      else if (Set("spawn", "stop", "clean").contains(event))
        { ...session, phase: advance(session.phase, event, session.generation == epoch, verified) }
      else session)
  }

  action step = {
    nondet id = Set(1, 2).oneOf()
    nondet obsolete = Set(false, true).oneOf()
    nondet verified = Set(false, true).oneOf()
    nondet event = Set("review", "ready", "cancel", "reset", "archive", "reserve", "spawn", "stop", "clean").oneOf()
    val session = sessions.get(id)
    val latest = if (Set("spawn", "stop", "clean").contains(event)) session.generation else session.request
    operate(id, event, latest - (if (obsolete) 1 else 0), verified)
  }

  val safe = Set(1, 2).forall(id => {
    val session = sessions.get(id)
    and {
      (session.approval > 0 or session.preparing) implies (session.phase == "stopped" and not(session.archived)),
      session.approval > 0 implies (session.approval == session.request and not(session.preparing)),
      session.archived implies session.phase == "stopped",
      session.phase != "stopped" implies session.generation > 0
    }
  })

  val resetWhilePreparing = [
    "stopped",
    advance("stopped", "reserve", true, true),
    advance("starting", "reset", true, true),
    advance("stopping", "clean", true, true)
  ]

  run resetWhileStartingTest = init
    .then(operate(1, "review", 0, true))
    .then(operate(1, "ready", 1, true))
    .then(operate(1, "reserve", 1, true))
    .expect(sessions.get(1).phase == "starting" and sessions.get(1).approval == 0)
    .then(operate(1, "reset", 1, true))
    .then(operate(1, "archive", 1, true))
    .expect(sessions.get(1).phase == "stopping" and not(sessions.get(1).archived))
    .then(operate(1, "clean", 1, true))
    .then(operate(1, "archive", 1, true))
    .expect(sessions.get(1).archived and safe)

  run approvalOwnershipAndStopOrderTest = init
    .then(operate(1, "review", 0, true))
    .then(operate(1, "review", 0, true))
    .then(operate(1, "ready", 1, true))
    .then(operate(1, "reserve", 1, true))
    .expect(sessions.get(1).phase == "stopped")
    .then(operate(1, "ready", 2, true))
    .then(operate(1, "cancel", 1, true))
    .then(operate(2, "reserve", 2, true))
    .expect(sessions.get(2) == empty)
    .then(operate(1, "reserve", 2, true))
    .then(operate(1, "spawn", 1, false))
    .expect(sessions.get(1).phase == "starting")
    .then(operate(1, "stop", 1, true))
    .then(operate(1, "spawn", 1, true))
    .then(operate(1, "clean", 1, false))
    .then(operate(1, "archive", 1, true))
    .expect(sessions.get(1).phase == "stopping" and not(sessions.get(1).archived))
    .then(operate(1, "clean", 1, true))
    .then(operate(1, "review", 2, true))
    .then(operate(1, "ready", 3, true))
    .then(operate(1, "reserve", 3, true))
    .then(operate(1, "spawn", 1, true))
    .expect(sessions.get(1).phase == "starting")
    .then(operate(1, "spawn", 2, true))
    .then(operate(1, "clean", 1, true))
    .expect(sessions.get(1).phase == "running")
    .then(operate(1, "stop", 2, true))
    .then(operate(1, "clean", 2, true))
    .then(operate(1, "review", 3, true))
    .then(operate(1, "reset", 4, true))
    .then(operate(1, "ready", 4, true))
    .expect(sessions.get(1).approval == 0)
    .then(operate(1, "review", 4, true))
    .then(operate(1, "ready", 5, true))
    .then(operate(1, "archive", 5, true))
    .then(operate(1, "reserve", 5, true))
    .expect(sessions.get(1).archived and sessions.get(1).phase == "stopped" and safe)
}
