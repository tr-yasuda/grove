import assert from "node:assert/strict";
import { z } from "zod";
import {
  advanceJavaRun,
  javaEvents,
  javaExceptionMatches,
  javaPhases,
  mayInspectJavaValue,
  type JavaExceptionStop,
} from "../src/modules/java/runContract.ts";
import { quintLines, typecheckQuint } from "./quintCli.ts";

const model = "specs/JavaRun.qnt";
const exceptionModes = [
  "off",
  "uncaught",
  "caught",
  "all",
] as const satisfies readonly JavaExceptionStop[];
const exceptionCases = exceptionModes.flatMap((mode, index) =>
  [false, true].map((caught) => ({ mode, index, caught })),
);
typecheckQuint(model);
const results = quintLines(
  `${model}::JavaRun`,
  'val result = check("none")',
  "List(result.seen.size(),result.generated,result.depth,result.frontier.size(),result.failures.size())",
  'check("unverified").failures.contains("ExactExecution")',
  'check("generation").failures.contains("ExactExecution")',
  'check("exceptionGeneration").failures.contains("ExactExecution")',
  'check("pauseGeneration").failures.contains("ExactExecution")',
  'check("descendants").failures.contains("GroupStopped")',
  'check("exceptionMode").failures.contains("SelectedException")',
  'check("foreignFrame").failures.contains("SelectedException")',
  'check("workerOwnership").failures.contains("ExactExecution")',
  "result.seen.exists(state => state.phase == Connecting)",
  "result.seen.exists(state => state.phase == Paused) and result.seen.exists(state => state.phase == Finished)",
  "result.seen.exists(state => state.pauseReason == CaughtException and state.exceptionMode == Caught) and result.seen.exists(state => state.pauseReason == UncaughtException and state.exceptionMode == Uncaught and not(state.versionMatches))",
  'val inspection = checkInspection("none")',
  "List(inspection.seen.size(),inspection.generated,inspection.depth,inspection.frontier.size(),inspection.failures.size())",
  'checkInspection("inspectionScope").failures.contains("ExactInspection")',
  'checkInspection("inspectionRequest").failures.contains("ExactInspection")',
  "inspection.seen.exists(state => state.pending and state.displayed)",
  ...exceptionCases.map(
    ({ index, caught }) =>
      `matchesException(exceptionModes[${index}], ${caught})`,
  ),
  "transitionMatrix",
).filter(Boolean);
const [
  counts,
  unverified,
  generation,
  exceptionGeneration,
  pauseGeneration,
  descendants,
  exceptionMode,
  foreignFrame,
  workerOwnership,
  reachedConnection,
  reached,
  reachedExceptions,
  inspectionCounts,
  invalidScope,
  invalidRequest,
  repeatedInspection,
  ...replay
] = results;
assert.deepEqual(JSON.parse(counts), [151, 728, 7, 0, 0]);
assert.deepEqual(
  [
    unverified,
    generation,
    exceptionGeneration,
    pauseGeneration,
    descendants,
    exceptionMode,
    foreignFrame,
    workerOwnership,
    reachedConnection,
    reached,
    reachedExceptions,
  ],
  Array(11).fill("true"),
);
assert.deepEqual(JSON.parse(inspectionCounts), [9, 29, 5, 0, 0]);
assert.deepEqual(
  [invalidScope, invalidRequest, repeatedInspection],
  Array(3).fill("true"),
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
const inspections = z
  .array(z.tuple([phase, flag, flag, flag]))
  .parse(
    JSON.parse(quintLines(`${model}::JavaRun`, "inspectionMatrix").join("\n")),
  );
assert.equal(inspections.length, javaPhases.length * 4);
assert.equal(
  new Set(inspections.map((row) => row.slice(0, 3).join(","))).size,
  inspections.length,
);
for (const [before, sameExecution, samePause, allowed] of inspections) {
  assert.equal(
    mayInspectJavaValue(
      javaPhases[before],
      sameExecution === 1,
      samePause === 1,
    ),
    allowed === 1,
  );
}
for (const [row, { mode, caught }] of exceptionCases.entries()) {
  assert.equal(String(javaExceptionMatches(mode, caught)), replay[row]);
}
assert(
  !javaExceptionMatches(undefined, true) &&
    !javaExceptionMatches(undefined, false),
);
const transitions = z
  .array(z.tuple([phase, event, flag, flag, phase]))
  .parse(JSON.parse(replay.slice(exceptionCases.length).join("\n")));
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
