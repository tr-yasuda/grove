// 1件の依頼・レビュー送信。画面と下書きは独立に変わる。
// 「戻った」は同じ表示内容だが送信時とは世代が異なる。
module Submission {
  import Exploration.* from "./Exploration"
  type State = { prompt:bool, view:str, draft:str, status:str, clear:bool, follow:bool }
  pure val initial: Set[State] = Set(true,false).map(prompt => {
    prompt:prompt, view:"original", draft:"original", status:"pending", clear:false, follow:false
  })

  pure def successors(s:State, fault:str):Set[State] = {
    val view = if (s.view == "original") "away" else "returned"
    val draft = if (s.draft == "original") "edited" else "retyped"
    val sameView = s.view == "original" or (fault == "samePage" and s.view == "returned")
    val sameDraft = s.draft == "original" or (fault == "sameText" and s.draft == "retyped")
    if (s.status != "pending") Set(s)
    else Set({ ...s, view:view }, { ...s, draft:draft },
      { ...s, status:"failed", clear:fault == "lost" },
      { ...s, status:"accepted",
        clear:(s.prompt or fault == "review") and sameDraft and (sameView or fault != "unmount"),
        follow:sameView or fault == "late" })
  }
  pure def violations(s:State):Set[str] = {
    val mustClear = s.prompt and s.draft == "original" and s.status == "accepted"
    val mayMove = s.view == "original" and s.status == "accepted"
    (if (s.clear == mustClear) Set() else Set("SubmittedDraftOnly"))
      .union(if (s.follow == mayMove) Set() else Set("OriginViewOnly"))
  }
  // 同じ比較へ戻っても登録結果を受け取るまで再送しない。
  pure def commentCases(losePending: bool): List[List[bool]] =
    Set(false,true).map(returned => (if (returned) Set(false,true) else Set(false)).map(edited =>
      Set(false,true).map(success =>
        List(returned, edited, success, returned and losePending, success and not(edited))
      ))).flatten().flatten().fold(List(), (rows,row) => rows.append(row))
  // 送信中の記録と別の版を保存した場合、以前の受付で新しい版を消さない。
  pure val recoveryCases = Set("current", "previous", "none").map(marker =>
    Set(false, true).map(accepted => {
      val expected = if (marker != "current") "draft"
        else if (accepted) "cleared"
        else "deliveryUnknown"
      List(marker, if (accepted) "accepted" else "unconfirmed", expected)
    })
  ).flatten().fold(List(), (cases, row) => cases.append(row))

  pure def check(fault:str):ExplorationResult[State] =
    explore(initial, s => successors(s,fault), violations, explorationLimit)
  pure def decisions(states:Set[State]):List[List[bool]] =
    states.filter(s => s.status != "pending").map(s =>
      List(s.prompt, s.status == "accepted", s.draft == "original", s.view == "original", s.clear, s.follow)
    ).fold(List(), (cases,row) => cases.append(row))
}
