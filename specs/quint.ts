import { typecheckQuint, checkSafety, quintLines } from "./quintCli.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  advance,
  phases,
  sessionEvents,
} from "../src/modules/sessions/lifecycle.ts";
import { Store } from "../src/store.ts";

import { logger } from "../src/platform/logger.ts";
const spec = "specs/Lifecycle.qnt";
logger.info(typecheckQuint(spec));
logger.info(checkSafety(spec));
const transitions = phases.flatMap((phase, phaseIndex) =>
  sessionEvents.map((event, eventIndex) => ({
    phase,
    event,
    phaseIndex,
    eventIndex,
  })),
);
assert.equal(transitions.length, 48);
const outputs = quintLines(
  `${spec}::Lifecycle`,
  ...transitions.map(
    ({ phaseIndex, eventIndex }) => `advance(${phaseIndex}, ${eventIndex})`,
  ),
);
assert.equal(outputs.length, transitions.length);
const scratch = mkdtempSync(join(tmpdir(), "grove-spec-"));
try {
  const database = join(scratch, "sessions.db");
  const initial = new Store(database);
  let proof = readFileSync("specs/Grove.lean", "utf8");
  for (const [
    index,
    { phase, event, phaseIndex, eventIndex },
  ] of transitions.entries()) {
    const result = outputs[index];
    assert.match(result, /^[0-5]$/);
    const expected = phases[Number(result)];
    assert.equal(advance(phase, event), expected, `${phase} / ${event}`);
    proof += `\nexample : nextState ${phaseIndex} ${eventIndex} = ${result} := rfl\n`;
    const id = String(index);
    initial.add({
      id,
      name: id,
      cwd: id,
      base: "base",
      repo: "project",
      state: phase,
      archived: 0,
    });
    if (event !== "restart") {
      initial.transition(id, event);
      assert.equal(initial.get(id).state, expected);
    }
  }
  initial.db.close();
  const recovered = new Store(database);
  for (const [index, { event }] of transitions.entries()) {
    if (event === "restart")
      assert.equal(
        recovered.get(String(index)).state,
        phases[Number(outputs[index])],
      );
  }
  recovered.db.close();
  const agreement = join(scratch, "Agreement.lean");
  writeFileSync(agreement, proof);
  const version = readFileSync("lean-toolchain", "utf8")
    .trim()
    .split(":v")
    .at(-1);
  assert.ok(
    execFileSync("lean", ["--version"], { encoding: "utf8" }).includes(
      `version ${version},`,
    ),
  );
  execFileSync("lean", ["-DwarningAsError=true", agreement], {
    stdio: "inherit",
  });
  logger.info(
    "再起動を含む48通りの遷移が Quint、Lean 4、TypeScript、SQLite で一致",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
