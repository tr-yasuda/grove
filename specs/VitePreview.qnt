module VitePreview {
  pure def advance(phase: str, event: str, current: bool): str =
    if (not(current)) phase
    else if (event == "start" and phase.in(Set("idle", "finished"))) "starting"
    else if (event == "ready" and phase == "starting") "ready"
    else if (event == "stop" and phase.in(Set("starting", "ready"))) "stopping"
    else if (event == "closed" and phase == "stopping") "finished"
    else phase

  type Preview = { phase: str, approval: bool, generation: int, port: int,
                   window: bool, admission: bool }
  var previews: int -> Preview
  var foreign: Set[int]

  val empty = {
    phase: "idle", approval: false, generation: 0, port: 0,
    window: false, admission: false
  }
  action init = all {
    previews' = Map(1 -> empty, 2 -> empty),
    foreign' = Set()
  }

  action operate(id: int, event: str, generation: int, port: int): bool = {
    val p = previews.get(id)
    val current = p.generation == generation
    val portFree = not(foreign.contains(port)) and
      Set(1, 2).forall(session => previews.get(session).port != port)
    val starting = event == "start" and p.approval and current and
      advance(p.phase, event, current) == "starting"
    val ready = event == "ready" and p.port != 0 and
      advance(p.phase, event, current) == "ready" and p.phase == "starting"
    val stopping = event == "stop" and
      advance(p.phase, event, current) == "stopping" and p.phase != "stopping"
    val closing = event == "closed" and not(p.admission) and not(p.window) and
      advance(p.phase, event, current) == "finished" and p.phase == "stopping"
    all {
      previews' = previews.set(id,
        if (starting) { ...p, phase: "starting", approval: false,
                        generation: p.generation + 1 }
        else if (event == "approve" and p.phase.in(Set("idle", "finished")))
          { ...p, approval: true }
        else if (event == "revoke") { ...p, approval: false }
        else if (event == "bind" and current and p.phase == "starting" and p.port == 0 and portFree)
          { ...p, port: port }
        else if (ready) { ...p, phase: "ready", window: true, admission: true }
        else if (stopping) { ...p, phase: "stopping", admission: false }
        else if (event == "destroy" and current and p.phase == "stopping")
          { ...p, window: false }
        else if (closing) { ...p, phase: "finished", port: 0 }
        else p),
      foreign' = if (event == "reuse" and portFree) foreign.union(Set(port)) else foreign
    }
  }

  action step = {
    nondet id = Set(1, 2).oneOf()
    nondet old = Set(false, true).oneOf()
    nondet port = Set(5173, 5174).oneOf()
    nondet event = Set("approve", "revoke", "start", "bind", "ready", "stop",
                       "destroy", "closed", "reuse").oneOf()
    operate(id, event, previews.get(id).generation - (if (old) 1 else 0), port)
  }

  val safe = and {
    previews.get(1).port != 0 implies previews.get(1).port != previews.get(2).port,
    Set(1, 2).forall(id => {
      val p = previews.get(id)
      and {
        p.port != 0 implies not(foreign.contains(p.port)),
        p.window implies p.port != 0,
        p.admission implies p.phase == "ready" and p.window,
        p.phase == "finished" implies p.port == 0 and not(p.window),
        p.approval implies p.phase.in(Set("idle", "finished"))
      }
    })
  }

  run parallelAndReuseTest = init
    .then(operate(1, "approve", 0, 5173))
    .then(operate(2, "approve", 0, 5173))
    .then(operate(1, "start", 0, 5173))
    .then(operate(2, "start", 0, 5173))
    .then(operate(1, "bind", 1, 5173))
    .then(operate(2, "bind", 1, 5173))
    .expect(previews.get(2).port == 0)
    .then(operate(2, "bind", 1, 5174))
    .then(operate(1, "ready", 1, 5173))
    .then(operate(2, "ready", 1, 5174))
    .expect(safe and previews.get(1).window and previews.get(2).window)
    .then(operate(1, "stop", 1, 5173))
    .then(operate(1, "closed", 1, 5173))
    .then(operate(1, "reuse", 1, 5173))
    .expect(not(foreign.contains(5173)) and not(previews.get(1).admission))
    .then(operate(1, "destroy", 1, 5173))
    .then(operate(1, "closed", 1, 5173))
    .then(operate(1, "reuse", 1, 5173))
    .expect(safe and foreign.contains(5173) and previews.get(2).admission)
    .then(operate(1, "ready", 1, 5173))
    .then(operate(1, "start", 1, 5173))
    .expect(previews.get(1).phase == "finished")

  run stoppedStartupTest = init
    .then(operate(1, "approve", 0, 5173))
    .then(operate(1, "start", 0, 5173))
    .then(operate(1, "bind", 1, 5173))
    .then(operate(1, "stop", 1, 5173))
    .then(operate(1, "ready", 1, 5173))
    .then(operate(1, "closed", 1, 5173))
    .then(operate(1, "approve", 1, 5173))
    .then(operate(1, "start", 1, 5173))
    .then(operate(1, "bind", 2, 5173))
    .then(operate(1, "ready", 1, 5173))
    .expect(previews.get(1).phase == "starting" and not(previews.get(1).window))
    .then(operate(1, "ready", 2, 5173))
    .expect(safe and previews.get(1).window)
}
