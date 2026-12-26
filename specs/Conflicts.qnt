// 予測不能=0、競合=1、コミットは正常かつ共通パスあり=2、共通パスなし=3。
// Git の終了コード 1 をファイル数によらず優先する。
module Conflicts {
  pure def verdict(exitCode: int, overlap: bool): int =
    if (exitCode == 1) 1
    else if (exitCode != 0) 0
    else if (overlap) 2 else 3
}
