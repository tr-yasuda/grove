// 2つの独立した変更を持つファイル。0=元、1=変更後、2=第三者が編集した版。
module Partial {
  type State = { staged: List[int], work: List[int] }
  pure val initial: State = { staged:[0,0], work:[1,1] }
  pure def applyChange(stage: bool, position:int): State =
    if(stage) initial.with("staged", initial.staged.replaceAt(position, 1))
    else initial.with("work", initial.work.replaceAt(position, 0))
  pure val edits = Set(0,1).map(operation => Set(0,1).map(position => {
    val result = applyChange(operation==0,position)
    List(operation,position,result.staged[0],result.staged[1],result.work[0],result.work[1])
  })).flatten().fold(List(),(rows,row)=>rows.append(row))
  // 変更箇所外を含むファイル全体、ステージ、実行権、HEADのどれかが変われば復旧しない。
  pure val faults = Set(0,1,2,3,4)
  pure def restore(stage:bool, change:int, fault:bool):bool =
    change==0 or (fault and ((stage and change==2) or (not(stage) and change==1)))
  pure def safe(fault:bool):bool =
    Set(false,true).forall(stage=>faults.forall(change =>
      not(restore(stage,change,fault)) or change==0))
  pure val undo = Set(0,1).map(operation => faults.map(change =>
    [operation, change, if(restore(operation==0,change,false)) 1 else 0]
  )).flatten().fold(List(),(rows,row)=>rows.append(row))
}
