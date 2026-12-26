// 0 は未確認、1 と 2 は異なるファイル差分。別ファイルの更新では版を変えない。
module ReviewProgress {
  type State = { version: int, viewed: int }
  pure val versions = Set(1, 2)
  pure val states = versions.map(v => Set(0, 1, 2).map(mark =>
    { version: v, viewed: mark })).flatten()
  pure def toggle(s: State): State =
    s.with("viewed", if (s.viewed == s.version) 0 else s.version)
  pure def status(s: State, fault: bool): int =
    if (s.viewed == 0) 0 else if (fault or s.version == s.viewed) 1 else 2
  pure def safe(fault: bool): bool =
    states.forall(s => versions.forall(v => {
      val updated = toggle(s).with("version", v)
      status(updated, fault) != 1 or v == s.version
    }))
  pure val progressCases = states.map(s =>
    List(s.version, s.viewed, status(s, false), toggle(s).viewed))
    .fold(List(), (rows, row) => rows.append(row))

  // 送信中・送達不明・送信済みの指摘は、対象行の一致だけでは移動できない。
  type Request = { delivery: int, original: int, target: int, blocked: int }
  pure val requests = Set(0,1,2,3).map(delivery => versions.map(original =>
    versions.map(target => Set(0,1).map(blocked =>
      {delivery: delivery, original: original, target: target, blocked: blocked}))))
    .flatten().flatten().flatten()
  pure def allowed(r: Request, fault: bool): bool =
    (r.delivery == 0 or (r.delivery == 2 and fault)) and r.original == 1
      and r.target == 2 and r.blocked == 0
  pure def draftOnly(fault: bool): bool =
    requests.forall(r => not(allowed(r, fault)) or r.delivery == 0)
  pure val moveCases = requests.map(r =>
    List(r.delivery, r.original, r.target, r.blocked, if (allowed(r, false)) 1 else 0))
    .fold(List(), (rows, row) => rows.append(row))

  // 新旧2件、容量2単位。新しい記録から残し、単独で上限を超す記録は除く。
  pure val sizes = Set(1,2,3)
  pure def retained(older:int, newest:int, limit:int, fault:bool): List[int] = {
    val recent = newest<=2
    val previous = older<=2 and (not(recent) or (limit==2 and (fault or newest+older<=2)))
    [older,newest,limit,if(previous) 1 else 0,if(recent) 1 else 0]
  }
  pure def bounded(fault:bool):bool =
    sizes.forall(a=>sizes.forall(b=>versions.forall(limit=>{
      val row=retained(a,b,limit,fault)
      a*row[3]+b*row[4]<=2 and row[3]+row[4]<=limit
    })))
  pure val retentionCases = sizes.map(a=>sizes.map(b=>versions.map(limit=>
    retained(a,b,limit,false)))).flatten().flatten().fold(List(),(rows,row)=>rows.append(row))

  // 0 は未指定。更新で比較先の固定を解除し、前回レビューからの比較だけを維持する。
  pure val bases = Set(0, 1, 2)
  pure def refreshed(base: int, point: int, pinned: int, fault: bool): int =
    if (base == point and (pinned == 0 or fault)) base else 0
  pure def refreshSafe(fault: bool): bool =
    bases.forall(base => bases.forall(point => Set(0,1).forall(pinned =>
      refreshed(base, point, pinned, fault) == 0 or
        (pinned == 0 and point != 0 and base == point))))
  pure val refreshCases = bases.map(base => bases.map(point => Set(0,1).map(pinned =>
    List(base, point, pinned, refreshed(base, point, pinned, false)))))
    .flatten().flatten().fold(List(), (rows, row) => rows.append(row))
}
