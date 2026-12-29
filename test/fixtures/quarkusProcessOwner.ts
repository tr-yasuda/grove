import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Service } from "../../src/service.ts";

const [profile, session] = process.argv.slice(2);
assert(profile && session && process.send);
const service = new Service(profile, () => {});
const approval = await service.api.prepareQuarkusDev(session);
assert.equal(approval.kind, "ready");
const run = service.api.startQuarkusDev(session, approval.token);
assert.equal(run.kind, "started");
process.on("message", (request) => {
  if (request !== "stop-and-pause") return;
  void service.api.stopQuarkusDev(session, run.id);
  process.send?.("paused", () => process.kill(process.pid, "SIGSTOP"));
});
const deadline = performance.now() + 5_000;
while (performance.now() < deadline) {
  const state = service.api.quarkusDevStatus(session);
  const log = state?.log.match(/^fixture-orphan (\d+) (\d+) (.+)$/m);
  if (log) {
    process.send({
      guardian: Number(log[1]),
      port: Number(log[2]),
      home: log[3],
    });
    break;
  }
  if (state?.phase === "stopped") throw Error("Fixture Maven stopped");
  await delay(50);
}
