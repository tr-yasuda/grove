// 同じファイルを実装とテストの両方に指定しても、片方の解除で他方は残る。
module QuintIntegration {
  // 選択仕様が開始版にない場合や別内容なら、確認キーが一致しても拒否する。
  pure def recorded(present: bool, same: bool): bool = present and same
  // 先に受け付けた保存だけを確認キーに反映する。
  pure def updatedKey(saveFirst: bool, bypass: bool): bool =
    saveFirst and not(bypass)
  pure def ordered(bypass: bool): bool =
    Set(true,false).forall(first => updatedKey(first,bypass) == first)
  // 0=照合前に保存され起動拒否、1=照合した版を起動、2=別の版を誤って起動。
  pure def launch(savedBefore: bool, unlocked: bool): int =
    if (savedBefore) 0 else if (unlocked) 2 else 1
  pure def sameVersion(unlocked: bool): bool =
    Set(true,false).forall(savedBefore => launch(savedBefore,unlocked) != 2)
  pure val ops = Set(0,1,2,3)
  pure def edit(links:Set[int], op:int, fault:bool):Set[int] =
    if (op<2) links.union(Set(op))
    else if (fault) Set()
    else links.exclude(Set(op-2))
  pure def safe(fault:bool):bool = ops.forall(first=>{
    val links = edit(Set(),first,fault)
    ops.forall(second=>{
      val updated = edit(links,second,fault)
      val other = 1 - (second % 2)
      updated.contains(other)==links.contains(other)
        and edit(updated,second,fault)==updated
    })
  })
  pure val pairs = ops.map(first=>ops.map(second=>{
    val links = edit(edit(Set(),first,false),second,false)
    [first,second,if(links.contains(0)) 1 else 0,if(links.contains(1)) 1 else 0]
  })).flatten().fold(List(),(rows,row)=>rows.append(row))
}
