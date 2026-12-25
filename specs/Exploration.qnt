module Exploration {
  // 残りの状態があれば上限到達を検査失敗にする。
  pure val explorationLimit = 20
  // frontier は未展開の状態だけを含む。探索回数を使い切っても
  // frontier が空でなければ完全探索と判定しない。
  type ExplorationResult[a] = {
    seen: Set[a], frontier: Set[a], failures: Set[str],
    generated: int, depth: int
  }
  pure def explore(initial: Set[a], nextStates: a => Set[a],
      broken: a => Set[str], limit: int): ExplorationResult[a] = {
    val start = { seen: initial, frontier: initial, failures: initial.map(broken).flatten(),
      generated: initial.size(), depth: 0 }
    range(0, limit).foldl(start, (search, _) =>
      if (search.frontier == Set() or search.failures != Set()) search
      else {
        val edges = search.frontier.map(origin => (origin, nextStates(origin)))
        val fresh = edges.map(edge => edge._2).flatten().exclude(search.seen)
        { seen: search.seen.union(fresh), frontier: fresh, failures: fresh.map(broken).flatten().union(
            if (edges.exists(edge => edge._2 == Set())) Set("Deadlock") else Set()),
          generated: edges.fold(search.generated, (count, edge) => count + edge._2.size()),
          depth: search.depth + 1 }
      })
  }
}
