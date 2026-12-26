module CompareJobs {
  pure def allowed(different:bool, ready:bool, first:bool, second:bool):bool =
    different and ready and first and second
  // 0=実行中、1=完了、2=失敗、3=中断。初回の結果が確定したら固定する。
  pure def finish(recorded:int, result:int, fault:bool):int =
    if(recorded==0 or fault) result else recorded
  pure def stable(fault:bool):bool =
    1.to(3).forall(first => 1.to(3).forall(later => finish(finish(0,first,fault),later,fault)==first))
}
