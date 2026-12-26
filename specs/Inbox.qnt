module Inbox {
  // Lifecycle の状態順。要対応、回答待ち、失敗、完了、実行中、中断。
  pure def visible(phase: int, archived: bool, viewIndex: int): bool =
    not(archived) and List(Set(2,4,5),Set(2),Set(4),Set(3),Set(1),Set(5))[viewIndex].contains(phase)
}
