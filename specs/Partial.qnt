// 2つの独立した変更を持つファイル。0=元、1=変更後、2=第三者が編集した版。
module Partial {
  type State = { staged: List[int], work: List[int] }
  pure val initial: State = { staged:[0,0], work:[1,1] }
  // 比較元を0とし、レビュー一覧が空でもステージと作業版が違えば選択可能。
  pure val paths = Set(0,1).map(staged => Set(0,1).map(work =>
    [staged,work,if(staged!=work) 1 else 0]
  )).flatten().fold(List(),(rows,row)=>rows.append(row))
  pure def applyChange(stage: bool, position:int): State =
    if(stage) initial.with("staged", initial.staged.replaceAt(position, 1))
    else initial.with("work", initial.work.replaceAt(position, 0))
  pure val edits = Set(0,1).map(operation => Set(0,1).map(position => {
    val result = applyChange(operation==0,position)
    List(operation,position,result.staged[0],result.staged[1],result.work[0],result.work[1])
  })).flatten().fold(List(),(rows,row)=>rows.append(row))
  // 片方が空のとき、両側とも先頭位置は 0。行数は操作元の値で決まる。
  pure val emptySides = Set(0,1).map(operation => Set(0,2).map(before => {
    val after = 2 - before
    val staged = if(operation==0) after else before
    val work = if(operation==1) before else after
    [operation,before,after,staged,work]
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

  // 対象のステージと作業ファイルは 0 が部分操作前、1 が操作後、2 が別の変更。
  type UndoState = { index: int, work: int, head: bool, mode: bool,
                     intent: bool, sameFile: bool, recorded: bool, writes: int }
  pure def undoStep(stage: bool, state: UndoState): int =
    if(not(state.recorded and state.head and state.mode)) 0
    else if(state.index == (if(stage) 1 else 0) and
            state.work == (if(stage) 0 else 1) and
            (not(state.intent) or state.sameFile)) 1
    else if(state.intent and state.index == 0 and state.work == 0) 2
    else 0
  pure def recordUndo(stage: bool, state: UndoState, available: bool): UndoState =
    if(undoStep(stage, state) == 1 and available) state.with("intent", true) else state
  pure def restoreContents(stage: bool, state: UndoState): UndoState =
    if(undoStep(stage, state) == 1 and state.intent)
      state.with("index", 0).with("work", 0).with("sameFile", false).with("writes", state.writes + 1)
    else state
  pure def clearRecord(stage: bool, state: UndoState, durable: bool, available: bool): UndoState =
    if(undoStep(stage, state) == 2 and durable and available) state.with("recorded", false) else state
  pure val undoResumeSafe = Set(false, true).forall(stage => {
    val applied = { index: if(stage) 1 else 0, work: if(stage) 0 else 1,
                    head: true, mode: true, intent: false, sameFile: true, recorded: true, writes: 0 }
    val prepared = recordUndo(stage, applied, true)
    val restored = clearRecord(stage, restoreContents(stage, prepared), true, false)
    val recovered = clearRecord(stage, restoreContents(stage, restored), true, true)
    val changed = Set(restored.with("index", 2), restored.with("work", 2),
                      restored.with("head", false), restored.with("mode", false),
                      restored.with("index", applied.index).with("work", applied.work))
    and {
      restoreContents(stage, recordUndo(stage, applied, false)) == applied,
      prepared.intent and prepared.recorded and prepared.writes == 0,
      restoreContents(stage, prepared.with("work", 2)).writes == 0,
      restored.recorded and restored.writes == 1,
      clearRecord(stage, restored, false, true) == restored,
      not(recovered.recorded) and recovered.writes == 1,
      clearRecord(stage, restoreContents(stage, recovered), true, true) == recovered,
      changed.forall(state => clearRecord(stage, restoreContents(stage, state), true, true) == state),
      undoStep(stage, restored.with("intent", false)) == 0
    }
  })
  pure def statesFor(index: int, work: int): Set[UndoState] =
    Set(false,true).map(sameHead =>
      Set(false,true).map(mode =>
        Set(false,true).map(intent =>
          Set(false,true).map(sameFile =>
            { index: index, work: work, head: sameHead, mode: mode,
              intent: intent, sameFile: sameFile, recorded: true, writes: 0 }
          )
        ).flatten()
      ).flatten()
    ).flatten()
  pure val undoStates = Set(0,1,2).map(index =>
    Set(0,1,2).map(work => statesFor(index, work)).flatten()
  ).flatten()
  pure val undoResume = Set(0,1).map(operation => undoStates.map(state =>
    [operation, state.index, state.work, if(state.head) 1 else 0,
     if(state.mode) 1 else 0, if(state.intent) 1 else 0,
     if(state.sameFile) 1 else 0, undoStep(operation==0, state)]
  )).flatten().fold(List(),(rows,row)=>rows.append(row))
}
