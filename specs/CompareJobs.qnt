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
  // 保存は、比較専用の初回実行で不在を確認し、完了後に同じ作業先から有効な画像を取得した場合に限る。
  pure def saveScreenshot(first:bool, approved:bool, absent:bool, outcome:int, sameCheckout:bool, validPng:bool, expired:bool):bool =
    first and approved and absent and outcome==1 and sameCheckout and validPng and not(expired)
  // 再起動や後続実行は、初回の失敗・中断を含めて保存内容を差し替えない。
  pure def screenshotTerminal(recorded:int, image:int, later:int, fault:bool):int =
    if(recorded==0 or fault) later else image
  pure def screenshotStable(fault:bool):bool =
    1.to(3).forall(first => 0.to(2).forall(saved => 0.to(2).forall(later =>
      screenshotTerminal(first,saved,later,fault)==saved)))
}
