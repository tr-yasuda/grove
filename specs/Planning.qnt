module Planning {
  // Three distinct tasks, each possible directed edge encoded by one bit.
  pure def edge(mask:int, a:int, b:int):bool =
    if(a==b) false else (mask / (2 ^ (a*2+(if (b<a) b else b-1)))) % 2 == 1
  pure def cycle(mask:int, a:int, b:int):bool =
    a==b or edge(mask,b,a) or 0.to(2).exists(c => edge(mask,b,c) and edge(mask,c,a))
  pure val graphCases=0.to(63).map(m=>0.to(2).map(a=>0.to(2).map(b=>
    List(m,a,b,if(cycle(m,a,b)) 1 else 0)))).flatten().flatten().fold(List(),(xs,x)=>xs.append(x))
  pure def admit(active:int, limit:int, blocked:bool, running:bool):bool =
    active+1<=limit and not(blocked or running)
}
