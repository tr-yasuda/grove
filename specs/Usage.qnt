// トークン値は累計の観測結果。0 は未観測、1 と 2 は異なる通知の値。
module Usage {
  type State = { tokens:int, primary:int, secondary:int }
  pure val initial:State = {tokens:0,primary:0,secondary:0}
  // 6 は使用率 101%、7 は無効な負の使用率。
  pure val events = Set(0,1,2,3,4,5,6,7)
  pure def advance(s:State, event:int, fault:int):State =
    if (event==0) s.with("tokens", if(fault==1) s.tokens+1 else 1)
    else if(event==1) s.with("tokens",2)
    else if(event==2) s.with("primary",1)
    else if(event==3) (if(fault==2) { ...s, secondary:1, primary:0 } else s.with("secondary",1))
    else if(event==4 and fault==3) s.with("tokens",2)
    else if(event==6) s.with("primary",if(fault==4) 100 else 101)
    else if(event==7 and fault==5) s.with("primary",-1)
    else s
  pure def safe(fault:int):bool = events.forall(first=> {
    val state = advance(initial,first,fault)
    advance(state,0,fault).tokens==1 and advance(state,3,fault).primary==state.primary
      and advance(state,4,fault)==state
      and advance(state,6,fault).primary==101 and advance(state,7,fault)==state
  })
  pure val pairs = events.map(first=>events.map(second=>{
    val state = advance(advance(initial,first,0),second,0)
    [first,second,state.tokens,state.primary,state.secondary]
  })).flatten().fold(List(),(rows,row)=>rows.append(row))
}
