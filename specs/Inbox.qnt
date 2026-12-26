module Inbox {
  // Lifecycle の状態順。要対応、回答待ち、失敗、完了、実行中、中断。
  pure def visible(phase: int, archived: bool, viewIndex: int): bool =
    not(archived) and List(Set(2,4,5),Set(2),Set(4),Set(3),Set(1),Set(5))[viewIndex].contains(phase)

  // 0〜2 の各行は要対応または実行中。3 はアーカイブ済み。
  // mode は通常、要対応、アーカイブの順。-1 は移動先なし。
  pure def listed(mask:int, mode:int, row:int):bool =
    if(mode==2) row==3
    else row!=3 and (mode==0 or (mask / (2 ^ row)) % 2 == 1)

  pure def cycle(mask:int, mode:int, selected:int, back:bool):int = {
    val rows = range(0,4).foldl(List(), (acc,i) => {
      val row = if(back) 3-i else i
      if(listed(mask,mode,row)) acc.append(row) else acc
    })
    val position = rows.indices().fold(-1,(found,i)=>if(rows[i]==selected) i else found)
    if(rows.length()==0) -1 else rows[(position+1) % rows.length()]
  }
  pure def onlyListed(ignoreInbox:bool):bool =
    0.to(7).forall(mask=>0.to(3).forall(selected=>Set(false,true).forall(back=>{
      val target = cycle(mask,if(ignoreInbox) 0 else 1,selected,back)
      if(mask==0) target == -1 else target>=0 and listed(mask,1,target)
    })))
}
