// 記録済みの同じ版だけを独立レビューに渡す。古い版・未記録・重複送信は禁止。
module Candidates {
  pure def allowed(archived: bool, busy: bool, latest: int, requested: int, reviewed: int): bool =
    not(archived) and not(busy) and latest != 0 and latest == requested and reviewed != requested
  // 候補と独立レビューの開始版を、スレッド初期化完了後に再照合する。
  pure def dispatch(requested: int, actual: int, owned: bool, sameDir: bool, cancelled: bool): bool =
    requested == actual and owned and sameDir and not(cancelled)
  // 照合後に保存を受け付けても、ロックを早期解放しない限り起動時点の版は変わらない。
  pure def changedBeforeDispatch(save: bool, releaseEarly: bool): bool =
    save and releaseEarly
  var current: int
  var reviewed: int
  var stale: bool
  action init = all {current'=1,reviewed'=0,stale'=false}
  action step = {
    nondet request = 1.to(2).oneOf()
    nondet working = Set(true,false).oneOf()
    nondet archived = Set(true,false).oneOf()
    nondet following = 0.to(2).oneOf()
    nondet owned = Set(true,false).oneOf()
    nondet sameDir = Set(true,false).oneOf()
    nondet cancelled = Set(true,false).oneOf()
    val start = allowed(archived,working,current,request,reviewed)
    val sent = start and dispatch(request,following,owned,sameDir,cancelled)
    all {
      current'=following,
      reviewed'=if (start) request else reviewed,
      stale'=((start and (archived or working or request!=current or reviewed==request))
        or (sent and (current!=following or not(owned) or not(sameDir) or cancelled)))
    }
  }
  val safe = not(stale)
}
