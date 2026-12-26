// 版は、選んだ作業ツリー、ファイル、HEAD、競合ステージ、作業ファイルの状態を表す。
module ConflictResolution {
  type Preview = { session: int, head: int, stages: int, file: int, work: int }
  type State = { current: Preview, expected: Preview, index: int, other: int,
                 ready: bool, saved: bool, markers: bool }

  pure val initial = {
    session: 0, head: 0, stages: 0, file: 0, work: 0
  }
  pure val start: State = {
    current: initial, expected: initial, index: -1, other: 42,
    ready: true, saved: true, markers: false
  }

  pure def confirm(state: State): State =
    if (state.ready and state.saved and not(state.markers)
        and state.index == -1 and state.current == state.expected)
      state.with("index", state.current.work)
    else state

  pure val cases = [
    start,
    start.with("current", initial.with("session", 1)),
    start.with("current", initial.with("head", 1)),
    start.with("current", initial.with("stages", 1)),
    start.with("current", initial.with("file", 1)),
    start.with("current", initial.with("work", 1)),
    start.with("ready", false),
    start.with("saved", false),
    start.with("markers", true),
    start.with("index", 7)
  ]

  pure val results = cases.foldl(List(), (rows, state) => {
    val result = confirm(state)
    rows.append([result.index, result.other, result.current.work, confirm(result).index])
  })
}
