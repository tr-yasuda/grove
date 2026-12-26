module CompareJobs {
  pure def allowed(different:bool, ready:bool, first:bool, second:bool):bool =
    different and ready and first and second
  // タスク探索を待つ間に版、所有権、作業ディレクトリ、停止状態が変わり得る。
  pure def launch(startTree:bool, finalTree:bool, owned:bool, sameDir:bool, stopped:bool, sameTask:bool):bool =
    startTree and finalTree and owned and sameDir and not(stopped) and sameTask
  // 0=実行中、1=完了、2=失敗、3=中断。初回の結果が確定したら固定する。
  pure def finish(recorded:int, result:int, fault:bool):int =
    if(recorded==0 or fault) result else recorded
  pure def stable(fault:bool):bool =
    1.to(3).forall(first => 1.to(3).forall(later => finish(finish(0,first,fault),later,fault)==first))
}
