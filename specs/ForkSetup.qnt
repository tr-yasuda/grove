module ForkSetup {
  // Only matching local definitions are selectable. Selecting never runs a task.
  pure val steps = Set(List(), List(0), List(1), List(0,1), List(1,0))
  pure val operations = Set(0,1,2)
  pure def edit(plan:List[int], key:int, op:int):List[int] =
    if (op == 0) (if (plan.indices().exists(i => plan[i]==key)) plan else plan.append(key))
    else if(op==1) (if(plan.length()==2 and plan[1]==key) List(plan[1],plan[0]) else plan)
    else plan.foldl(List(), (acc, element) => if(element == key) acc else acc.append(element))
  pure def linked(sameKey:bool, sameCommand:bool):bool=sameKey and sameCommand
  pure def limit(until:int,cursor:int):int=if(cursor<0 or cursor>until) until else cursor
  pure val safe = steps.forall(plan => operations.forall(op => Set(0,1).forall(key => steps.contains(edit(plan,key,op)))))
  pure val frozen = 0.to(3).forall(until => (-1).to(5).forall(cursor => limit(until,cursor)<=until))
}
