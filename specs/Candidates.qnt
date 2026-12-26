// 記録済みの同じ版だけを独立レビューに渡す。古い版・未記録・重複送信は禁止。
module Candidates {
  pure def allowed(archived: bool, busy: bool, latest: int, requested: int, reviewed: int): bool =
    not(archived) and not(busy) and latest != 0 and latest == requested and reviewed != requested
  var current: int
  var reviewed: int
  var stale: bool
  action init = all {current'=1,reviewed'=0,stale'=false}
  action step = {
    nondet request = 1.to(2).oneOf()
    nondet working = Set(true,false).oneOf()
    nondet archived = Set(true,false).oneOf()
    nondet following = 0.to(2).oneOf()
    val start = allowed(archived,working,current,request,reviewed)
    all {
      current'=following,
      reviewed'=if (start) request else reviewed,
      stale'=(start and (archived or working or request!=current or reviewed==request))
    }
  }
  val safe = not(stale)
}
