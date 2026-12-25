------------------------- MODULE Permissions -------------------------
CONSTANT Fault
VARIABLES requested, offered, state, decision, grant, scope

Rights == {"network", "files"}
Choices == {"accept","decline"}
Init ==
  /\ requested \in SUBSET Rights
  /\ offered \in SUBSET Choices
  /\ state = "waiting"
  /\ decision = "none"
  /\ grant = {}
  /\ scope = "none"

Answer(choice) ==
  /\ state = "waiting"
  /\ choice \in offered \/ Fault = "unavailable"
  /\ state' = "answered"
  /\ decision' = choice
  /\ grant' = IF choice = "accept" THEN
                IF Fault = "escalation" THEN Rights ELSE requested
              ELSE {}
  /\ scope' = IF Fault = "sticky" THEN "session" ELSE "turn"
  /\ UNCHANGED <<requested, offered>>

EndTurn ==
  /\ state' = "closed"
  /\ grant' = {}
  /\ scope' = "none"
  /\ UNCHANGED <<requested, offered, decision>>

Next == EndTurn \/ \E choice \in Choices : Answer(choice)
OnlyOffered == decision = "none" \/ decision \in offered
NoExcess ==
  /\ grant \subseteq requested
  /\ decision # "accept" => grant = {}
TurnOnly ==
  /\ scope \in {"none","turn"}
  /\ state = "closed" => (scope = "none" /\ grant = {})
=======================================================================
