--------------------------- MODULE Sessions ---------------------------
EXTENDS Naturals

CONSTANTS SessionsSet, Trees, Tickets, Fault
VARIABLES cwd, phase, archived, turns, pending, used, online, invalidReply

Active == {"running", "waiting"}
Terminal == {"failed", "completed", "interrupted"}
Slot(v) == [s \in SessionsSet |-> v]
Idle == Slot(0)
EmptyQueue == Slot({})
AllPending == UNION {pending[s] : s \in SessionsSet}

Init ==
  /\ cwd = Idle
  /\ phase = Slot("absent")
  /\ archived = {}
  /\ turns = Idle
  /\ pending = EmptyQueue
  /\ used = {}
  /\ online = TRUE
  /\ invalidReply = FALSE

\* Registration does not release the tree when a session is archived.
Create(s, t) ==
  /\ phase[s] = "absent"
  /\ Fault = "share" \/ t \notin {cwd[x] : x \in SessionsSet}
  /\ cwd' = [cwd EXCEPT ![s] = t]
  /\ phase' = [phase EXCEPT ![s] = "ready"]
  /\ UNCHANGED <<archived, turns, pending, used, online, invalidReply>>

Archive(s) ==
  /\ phase[s] # "absent"
  /\ turns[s] = 0
  /\ archived' = IF s \in archived THEN archived \ {s} ELSE archived \cup {s}
  /\ UNCHANGED <<cwd, phase, turns, pending, used, online, invalidReply>>

\* Reservation is synchronous, before Git or provider I/O.
Start(s) ==
  /\ phase[s] # "absent"
  /\ s \notin archived
  /\ turns[s] = 0 \/ Fault = "duplicate"
  /\ turns' = [turns EXCEPT ![s] = @ + 1]
  /\ phase' = [phase EXCEPT ![s] = "running"]
  /\ UNCHANGED <<cwd, archived, pending, used, online, invalidReply>>

Request(s, k) ==
  /\ turns[s] = 1
  /\ k \notin used
  /\ used' = used \cup {k}
  /\ pending' = [pending EXCEPT ![s] = @ \cup {k}]
  /\ phase' = [phase EXCEPT ![s] = "waiting"]
  /\ UNCHANGED <<cwd, archived, turns, online, invalidReply>>

\* The environment may offer any ticket, including one withdrawn or used
\* in another session. Disabled replies have no state-changing effect.
Consume(s, k) ==
  /\ turns[s] = 1
  /\ \/ k \in pending[s]
     \/ Fault = "foreign" /\ k \in AllPending
     \/ Fault = "replay" /\ k \in used \ AllPending
  /\ invalidReply' = (k \notin pending[s])
  /\ pending' = [pending EXCEPT ![s] = @ \ {k}]
  /\ phase' = [phase EXCEPT ![s] =
       IF pending'[s] = {} THEN "running" ELSE "waiting"]
  /\ UNCHANGED <<cwd, archived, turns, online, used>>

Finish(s, result) ==
  /\ turns[s] = 1
  /\ turns' = [turns EXCEPT ![s] = 0]
  /\ pending' = [pending EXCEPT ![s] = {}]
  /\ phase' = [phase EXCEPT ![s] = result]
  /\ UNCHANGED <<cwd, archived, online, used, invalidReply>>

Crash ==
  /\ online' = FALSE
  /\ turns' = Idle
  /\ pending' = EmptyQueue
  /\ UNCHANGED <<cwd, phase, archived, used, invalidReply>>

Recover ==
  /\ ~online
  /\ online' = TRUE
  /\ phase' = [s \in SessionsSet |->
       IF phase[s] \in Active /\ Fault # "skipRecovery"
       THEN "interrupted" ELSE phase[s]]
  /\ UNCHANGED <<cwd, turns, archived, pending, used, invalidReply>>

Next ==
  \/ Recover
  \/ /\ online
     /\ \/ Crash
        \/ \E s \in SessionsSet :
             \/ \E t \in Trees : Create(s, t)
             \/ Archive(s)
             \/ Start(s)
             \/ \E k \in Tickets : Request(s, k) \/ Consume(s, k)
             \/ \E result \in Terminal : Finish(s, result)

OneTurn == \A s \in SessionsSet : turns[s] \in 0..1
NoForeignOrStaleReply == ~invalidReply
UniqueWorktree ==
  \A s, x \in SessionsSet : s # x /\ cwd[s] # 0 => cwd[s] # cwd[x]
Consistent ==
  /\ archived \subseteq SessionsSet
  /\ AllPending \subseteq used
  /\ used \subseteq Tickets
  /\ ~online => (turns = Idle /\ pending = EmptyQueue)
  /\ \A s \in SessionsSet :
       /\ phase[s] \in Active \cup Terminal \cup {"absent", "ready"}
       /\ (phase[s] = "absent") <=> (cwd[s] = 0)
       /\ cwd[s] \in Trees \cup {0}
       /\ s \in archived => (turns[s] = 0 /\ cwd[s] # 0)
       /\ (turns[s] = 1) <=> (online /\ phase[s] \in Active)
       /\ (pending[s] # {}) <=> (online /\ phase[s] = "waiting")
       /\ \A x \in SessionsSet \ {s} : pending[s] \cap pending[x] = {}
=======================================================================
