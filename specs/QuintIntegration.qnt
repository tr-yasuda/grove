// 同じファイルを実装とテストの両方に指定しても、片方の解除で他方は残る。
module QuintIntegration {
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
