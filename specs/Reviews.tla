---------------------------- MODULE Reviews ----------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES revision, valid, delivery, stage, epoch, consent, online, error

Rows(v) == <<v, v>>
Init ==
  /\ revision = 1
  /\ valid \in BOOLEAN
  /\ delivery = Rows("draft")
  /\ stage = "idle"
  /\ epoch = 0
  /\ consent = 0
  /\ online = TRUE
  /\ error = ""

\* Two comments refer to immutable target 1. valid represents line, side,
\* path and excerpt checks for the whole batch. An external edit can occur
\* between local validation and the provider's thread/resume reply.
Edit ==
  /\ revision' = 3 - revision
  /\ UNCHANGED <<valid, delivery, stage, epoch, consent, online, error>>

Begin(k) ==
  /\ stage = "idle"
  /\ epoch < 2
  /\ delivery # Rows("sent")
  /\ revision = 1
  /\ valid
  /\ consent' = k
  /\ stage' = "checking"
  /\ UNCHANGED <<revision, valid, epoch, delivery, online, error>>

Cancel ==
  /\ stage \in {"checking", "sending"}
  /\ stage' = IF stage = "checking" THEN "cancelled" ELSE "stopping"
  /\ UNCHANGED <<revision, valid, epoch, delivery, consent, online, error>>

Dispatch ==
  /\ stage = "checking" \/ (Fault = "lateStart" /\ stage = "cancelled")
  /\ revision = 1 \/ Fault = "stale"
  /\ consent = epoch \/ Fault = "unconfirmed"
  /\ delivery' = Rows("sending")
  /\ stage' = "sending"
  /\ epoch' = epoch + 1
  /\ error' = CASE revision # 1 -> "stale"
                [] stage # "checking" -> "cancelled"
                [] consent # epoch -> "replay"
                [] OTHER -> ""
  /\ UNCHANGED <<revision, valid, consent, online>>

Abort ==
  /\ stage \in {"checking", "cancelled", "sending", "stopping"}
  /\ stage' = "idle"
  /\ delivery' = IF delivery = Rows("sending") THEN Rows("uncertain") ELSE delivery
  /\ UNCHANGED <<revision, valid, epoch, consent, online, error>>

\* A successful server result may race an interrupt. Only confirmed
\* completion can finalize the batch, never the cancellation itself.
Complete ==
  /\ stage \in {"sending", "stopping"}
  /\ stage' = "done"
  /\ delivery' = IF Fault = "splitCommit" THEN <<"sent", "sending">> ELSE Rows("sent")
  /\ UNCHANGED <<revision, valid, epoch, consent, online, error>>

Crash ==
  /\ online' = FALSE
  /\ consent' = 0
  /\ UNCHANGED <<revision, valid, stage, epoch, delivery, error>>

Recover ==
  /\ ~online
  /\ online' = TRUE
  /\ stage' = IF stage = "done" THEN "done" ELSE "idle"
  /\ delivery' = IF delivery = Rows("sending")
       THEN Rows(IF Fault = "forget" THEN "draft" ELSE "uncertain") ELSE delivery
  /\ UNCHANGED <<revision, valid, epoch, consent, error>>

Next ==
  \/ Recover
  \/ /\ online
     /\ \/ Edit
        \/ \E k \in 0..epoch : Begin(k)
        \/ Cancel
        \/ Dispatch
        \/ Abort
        \/ Complete
        \/ Crash

ExactTarget == error # "stale"
Cancellation == error # "cancelled"
FreshConsent == error # "replay"
AtomicDelivery ==
  /\ (stage = "done") <=> (delivery = Rows("sent"))
  /\ (stage \in {"sending","stopping"}) <=> (delivery = Rows("sending"))
  /\ delivery[1] = delivery[2]
  /\ (epoch = 0) <=> (delivery = Rows("draft"))
  /\ ~valid => (epoch = 0)
=======================================================================
