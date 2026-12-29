module TomcatWar {
  pure def advance(phase: str, event: str, current: bool): str =
    if (not(current)) phase
    else if (event == "start" and phase == "stopped") "starting"
    else if (event == "deploy" and phase == "starting") "deployed"
    else if (event == "stop" and phase != "stopped") "stopping"
    else if (event == "clean") "stopped"
    else phase

  type Deployment = { phase: str, approval: bool, generation: int, http: bool }
  var deployments: int -> Deployment
  val empty = { phase: "stopped", approval: false, generation: 0, http: false }
  action init = { deployments' = Map(1 -> empty, 2 -> empty) }

  action operate(id: int, event: str, generation: int, verified: bool): bool = {
    val deployment = deployments.get(id)
    val current = deployment.generation == generation
    val phaseAfter = advance(deployment.phase, event, current)
    deployments' = deployments.set(id,
      if (event == "approve" and deployment.phase == "stopped") { ...deployment, approval: true }
      else if (event == "revoke") { ...deployment, approval: false }
      else if (event == "start" and deployment.approval and phaseAfter == "starting" and deployment.phase == "stopped")
        { ...deployment, phase: phaseAfter, approval: false, generation: deployment.generation + 1 }
      else if (event == "deploy" and phaseAfter == "deployed" and verified) { ...deployment, phase: phaseAfter }
      else if (event == "probe" and current and deployment.phase == "deployed" and verified)
        { ...deployment, http: true }
      else if (event == "stop" and phaseAfter == "stopping") { ...deployment, phase: phaseAfter, http: false }
      else if (event == "clean" and current and verified) { ...deployment, phase: phaseAfter, http: false }
      else deployment)
  }

  action step = {
    nondet id = Set(1, 2).oneOf()
    nondet obsolete = Set(false, true).oneOf()
    nondet verified = Set(false, true).oneOf()
    nondet event = Set("approve", "revoke", "start", "deploy", "probe", "stop", "clean").oneOf()
    operate(id, event, deployments.get(id).generation - (if (obsolete) 1 else 0), verified)
  }

  val safe = Set(1, 2).forall(id => {
    val deployment = deployments.get(id)
    and {
      deployment.approval implies deployment.phase == "stopped",
      deployment.http implies deployment.phase == "deployed",
      deployment.phase != "stopped" implies deployment.generation > 0
    }
  })

  run staleApprovalsAndResultsTest = init
    .then(operate(1, "approve", 0, true))
    .then(operate(2, "start", 0, true))
    .expect(deployments.get(2).phase == "stopped")
    .then(operate(1, "revoke", 0, true))
    .then(operate(1, "start", 0, true))
    .expect(deployments.get(1).phase == "stopped")
    .then(operate(1, "approve", 0, true))
    .then(operate(1, "start", 0, true))
    .then(operate(1, "stop", 1, true))
    .then(operate(1, "deploy", 1, true))
    .then(operate(1, "clean", 1, false))
    .then(operate(1, "approve", 1, true))
    .then(operate(1, "start", 1, true))
    .expect(deployments.get(1).phase == "stopping")
    .then(operate(1, "clean", 1, true))
    .then(operate(1, "approve", 1, true))
    .then(operate(1, "start", 1, true))
    .then(operate(1, "deploy", 1, true))
    .expect(deployments.get(1).phase == "starting")
    .then(operate(1, "deploy", 2, false))
    .expect(deployments.get(1).phase == "starting")
    .then(operate(1, "deploy", 2, true))
    .then(operate(1, "probe", 1, true))
    .then(operate(1, "probe", 2, false))
    .expect(deployments.get(1).phase == "deployed" and not(deployments.get(1).http))
    .then(operate(1, "probe", 2, true))
    .expect(safe and deployments.get(1).http)
    .then(operate(1, "stop", 2, true))
    .then(operate(1, "probe", 2, true))
    .expect(safe and not(deployments.get(1).http))
}
