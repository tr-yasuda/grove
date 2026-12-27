import assert from "node:assert/strict";
import { z } from "zod";
import {
  advanceJavaRun,
  javaEvents,
  javaPhases,
} from "../src/modules/java/runContract.ts";
import { quintLines, typecheckQuint } from "./quintCli.ts";

const model = "specs/JavaRun.qnt";
typecheckQuint(model);
const results = quintLines(
  `${model}::JavaRun`,
  'val result = check("none")',
  "List(result.seen.size(),result.generated,result.depth,result.frontier.size(),result.failures.size())",
  'check("unverified").failures.contains("ExactExecution")',
  'check("generation").failures.contains("ExactExecution")',
  'check("descendants").failures.contains("GroupStopped")',
  "result.seen.exists(state => state.phase == Paused) and result.seen.exists(state => state.phase == Finished)",
  "transitionMatrix",
);
const [counts, unverified, generation, descendants, reached, ...matrix] =
  results;
assert.deepEqual(JSON.parse(counts), [34, 133, 7, 0, 0]);
assert.deepEqual(
  [unverified, generation, descendants, reached],
  ["true", "true", "true", "true"],
);
const phase = z
  .int()
  .min(0)
  .max(javaPhases.length - 1);
const event = z
  .int()
  .min(0)
  .max(javaEvents.length - 1);
const flag = z.int().min(0).max(1);
const transitions = z
  .array(z.tuple([phase, event, flag, flag, phase]))
  .parse(JSON.parse(matrix.join("\n")));
assert.equal(transitions.length, javaPhases.length * javaEvents.length * 4);
assert.equal(
  new Set(transitions.map((row) => row.slice(0, 4).join(","))).size,
  transitions.length,
);
for (const [before, requested, current, valid, expected] of transitions) {
  assert.equal(
    advanceJavaRun(
      javaPhases[before],
      javaEvents[requested],
      current === 1,
      valid === 1,
    ),
    javaPhases[expected],
    JSON.stringify([before, requested, current, valid]),
  );
}
