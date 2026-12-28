// 2版の下書きと最大3回の送信を扱う。送信先の受け取りと画面の受け取りを別にする。
module GitHubDelivery {
  import Exploration.* from "./Exploration"

  type State = {
    active:int, sending:bool, pending:int, unconfirmed:int, confirmed:Set[int],
    posts:List[int], wrongTarget:bool,
  }
  type Result = { state:State, reply:str }
  pure val initial:State = {
    active:0, sending:false, pending:0, unconfirmed:0, confirmed:Set(),
    posts:List(), wrongTarget:false,
  }
  pure def reply(state:State, response:str):Result = { state:state, reply:response }

  pure def begin(s:State, draft:int):Result =
    if (s.active != 0 or s.pending != 0 or s.confirmed.contains(draft))
      reply(s, "rejected")
    else reply({ ...s, active:draft }, "started")

  pure def send(s:State, applied:bool):State =
    { ...s, sending:true, posts:s.posts.append(if (applied) s.active else -s.active) }

  pure def finish(s:State, response:str, fault:str):Result = {
    val discard = (response == "success" and fault == "earlyClear") or
      (response == "crashed" and fault == "volatileReceipt")
    reply({ ...s, active:0, sending:false, pending:if (discard) 0 else s.active,
      unconfirmed:s.active }, response)
  }

  pure def lastApplied(s:State):bool =
    if (s.posts.length() == 0) false else s.posts[s.posts.length() - 1] == s.pending

  pure def confirm(s:State, applied:bool, matches:bool, fault:str):Result =
    if (s.pending == 0 or (not(matches) and fault != "foreign")) reply(s, "rejected")
    else reply({ ...s, pending:0, unconfirmed:if (matches) 0 else s.unconfirmed,
      confirmed:if (applied) s.confirmed.union(Set(s.pending)) else s.confirmed }, "confirmed")

  pure def step(s:State, operation:str, fault:str):Result =
    if (operation == "beginFirst") begin(s, 1)
    else if (operation == "beginEdited") begin(s, 2)
    else if (operation == "success") finish(send(s, true), "success", fault)
    else if (operation == "lostAfterApply") finish(send(s, true), "lost", fault)
    else if (operation == "lostBeforeApply") finish(send(s, false), "lost", fault)
    else if (operation == "sendBeforeApply") reply(send(s, false), "waiting")
    else if (operation == "apply") reply({ ...s, posts:s.posts.replaceAt(s.posts.length() - 1, s.active) }, "waiting")
    else if (operation == "receiveSuccess") finish(s, "success", fault)
    else if (operation == "receiveLost") finish(s, "lost", fault)
    else if (operation == "crash")
      if (s.active == 0) reply(s, "crashed") else finish(s, "crashed", fault)
    else if (Set("differentHead", "differentRepository", "differentAccount").contains(operation))
      if (fault == "skip") finish(send({ ...s, wrongTarget:true }, true), "success", fault)
      else reply({ ...s, active:0 }, "rejected")
    else if (operation == "restart") reply(
      if (s.pending != 0 and lastApplied(s) and fault == "retry")
        { ...s, posts:s.posts.append(s.pending) } else s, "reopened")
    else if (Set("wrongSession", "oldReceipt").contains(operation)) confirm(s, true, false, fault)
    else if (operation == "confirmApplied") confirm(s, true, true, fault)
    else if (operation == "confirmNotApplied") confirm(s, false, true, fault)
    else reply(s, "invalid")

  pure def operations(s:State):Set[str] =
    if (s.sending) Set("beginFirst", "beginEdited", "crash", "receiveLost",
      if (s.posts[s.posts.length() - 1] < 0) "apply" else "receiveSuccess")
    else if (s.active != 0) Set("beginFirst", "beginEdited", "success", "crash", "sendBeforeApply",
      "lostAfterApply", "lostBeforeApply", "differentHead", "differentRepository", "differentAccount")
    else if (s.pending != 0) Set("beginFirst", "beginEdited", "crash", "restart", "wrongSession", "oldReceipt",
      if (lastApplied(s)) "confirmApplied" else "confirmNotApplied")
    else if (s.posts.length() < 3) Set("crash", "restart", "beginFirst", "beginEdited")
    else Set("crash", "restart")

  pure def violations(s:State):Set[str] = {
    val applied = s.posts.indices().filter(i => s.posts[i] > 0)
    (if (applied.size() != applied.map(i => s.posts[i]).size()) Set("NoReplay") else Set())
    .union(if (s.wrongTarget) Set("Revalidate") else Set())
    .union(if (s.pending != s.unconfirmed) Set("ExactConfirmation") else Set())
  }
  pure def check(fault:str):ExplorationResult[State] =
    explore(Set(initial), s => operations(s).map(operation => step(s,operation,fault).state), violations, explorationLimit)

  pure val earlyClearReplays = {
    val started = step(initial, "beginFirst", "earlyClear").state
    val unrecorded = step(started, "success", "earlyClear").state
    val reopened = step(step(unrecorded, "crash", "earlyClear").state, "restart", "earlyClear").state
    val retry = step(reopened, "beginFirst", "earlyClear").state
    violations(step(retry, "success", "earlyClear").state).contains("NoReplay")
  }

  pure def checkedStep(s:State, operation:str):Result =
    if (operations(s).contains(operation)) step(s, operation, "none") else reply(s, "invalid")

  pure def replayStep(s:State, operation:str):Result = {
    val started = checkedStep(s, "beginFirst")
    val actions = if (operation == "crashChecking") List("crash", "restart")
      else if (operation == "crashBeforeApply") List("sendBeforeApply", "crash", "restart")
      else if (operation == "crashAfterApply") List("sendBeforeApply", "apply", "crash", "restart")
      else if (operation == "crashBeforeAcknowledge") List("success", "crash", "restart")
      else List()
    if (actions.length() == 0) checkedStep(s, operation)
    else if (started.reply == "started")
      actions.foldl(started, (previous, nestedOperation) =>
        if (previous.reply == "invalid") previous else checkedStep(previous.state, nestedOperation))
    else reply(s, "invalid")
  }

  // 実装では API の応答、保留中の下書き、反映済みの版、gh の受信履歴を観測する。
  pure def trace(actions:List[str]):List[List[str]] =
    actions.foldl({ state:initial, observations:List() }, (history, operation) => {
      val result = replayStep(history.state, operation)
      val s = result.state
      val flags = List(operation, result.reply,
        if (s.pending == 1) "first" else if (s.pending == 2) "edited" else "none",
        if (s.confirmed.contains(1)) "applied" else "notApplied",
        if (s.confirmed.contains(2)) "applied" else "notApplied")
      val snapshot = s.posts.foldl(flags, (row, post) => row.append(
        if (post == 1) "firstApplied" else if (post == -1) "firstLost"
        else if (post == 2) "editedApplied" else "editedLost"))
      { state:s, observations:history.observations.append(snapshot) }
    }).observations

  pure val replayCases = List(
    List("beginFirst", "beginEdited", "lostAfterApply", "restart", "beginFirst", "beginEdited",
         "wrongSession", "confirmApplied", "restart", "beginFirst", "beginEdited", "success",
         "oldReceipt", "confirmApplied", "restart"),
    List("beginFirst", "lostBeforeApply", "restart", "beginFirst", "confirmNotApplied", "restart",
         "beginFirst", "success", "confirmApplied", "restart"),
    List("beginFirst", "success", "restart", "beginFirst", "confirmApplied", "restart", "beginFirst"),
    List("beginFirst", "differentHead", "restart", "beginFirst", "success", "confirmApplied"),
    List("beginFirst", "differentRepository", "restart", "beginFirst", "success", "confirmApplied"),
    List("beginFirst", "differentAccount", "restart", "beginFirst", "success", "confirmApplied"),
    List("crashChecking", "beginFirst", "confirmNotApplied", "beginFirst", "success", "confirmApplied"),
    List("crashBeforeApply", "beginFirst", "confirmNotApplied", "beginFirst", "success", "confirmApplied"),
    List("crashAfterApply", "beginFirst", "confirmApplied", "restart", "beginFirst"),
    List("crashBeforeAcknowledge", "beginFirst", "confirmApplied", "restart", "beginFirst")
  ).foldl(List(), (cases, operations) => cases.append(trace(operations)))

  pure val recoveryCases = Set(false,true).map(applied =>
    Set(false,true).map(same => List(applied,same,applied and same)))
    .flatten().fold(List(), (cases,row) => cases.append(row))
}
