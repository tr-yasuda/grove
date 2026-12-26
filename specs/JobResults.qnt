module JobResults {
  // 0 は未確認、1 と 2 は異なる Git tree。実行前の版は後から変更しない。
  type State = { before: int, observed: int, failed: bool, location: bool }
  pure val initial = Set(1,2).map(rev => Set(false,true).map(failed =>
    Set(false,true).map(location =>
      {before:rev,observed:0,failed:failed,location:location}))).flatten().flatten()
  pure def scan(s:State, revision:int):State = s.with("observed", revision)
  pure def badge(s:State):str =
    if(s.observed == 0) "unknown" else if(s.before == s.observed) "same" else "changed"
  pure def target(s:State, fault:bool):int =
    if(s.failed and s.location) (if(fault) s.observed else s.before) else 0
  pure val states = initial.map(s => Set(0,1,2).map(rev => scan(s,rev))).flatten()
  pure def safe(fault:bool):bool =
    states.forall(s => target(s,fault) == 0 or target(s,fault) == s.before)
  pure def rerunAllowed(sameSession:bool, hasKey:bool, confirmedKey:bool, idle:bool):bool =
    sameSession and hasKey and confirmedKey and idle
  pure val cases = states.map(s => List(s.before,s.observed,if (s.failed) 1 else 0,if(s.location) 1 else 0,if (badge(s) == "same") 1 else if (badge(s) == "changed") 2 else 0,target(s,false)))
    .fold(List(), (acc, row) => acc.append(row))
}
