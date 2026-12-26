module Impact {
  // 3ファイルの有向グラフ。辺は参照元から参照先。自己参照を除いた6辺。
  pure val nodes = Set(0,1,2)
  pure def links(graph:List[bool], src:int, dst:int):bool =
    if(src==dst) false else graph[src*2 + (if(dst<src) dst else dst-1)]
  pure def distance(graph:List[bool], seed:int, src:int):int =
    if(src==seed) 0
    else if(links(graph,src,seed)) 1
    else if(nodes.exists(mid => links(graph,src,mid) and links(graph,mid,seed))) 2
    else -1
  pure def cases(graph:List[bool]):List[List[int]] =
    List(0,1,2).foldl(List(), (rows,seed)=>rows.append(List(distance(graph,seed,0), distance(graph,seed,1), distance(graph,seed,2))))
}
