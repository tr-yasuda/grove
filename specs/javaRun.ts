import assert from "node:assert/strict";
import { z } from "zod";
import {
  advanceJavaRun,
  javaEvents,
  javaExceptionMatches,
  javaPhases,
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
  "result.seen.exists(state => state.phase == Paused) and result.seen.exists(state => state.phase == Finished)",
  "result.seen.exists(state => state.pauseReason == CaughtException and state.exceptionMode == Caught) and result.seen.exists(state => state.pauseReason == UncaughtException and state.exceptionMode == Uncaught and not(state.versionMatches))",
  ...exceptionCases.map(
    ({ index, caught }) =>
      `matchesException(exceptionModes[${index}], ${caught})`,
  ),
  "transitionMatrix",
);
const [
  counts,
  unverified,
  generation,
  exceptionGeneration,
  pauseGeneration,
  descendants,
  exceptionMode,
  foreignFrame,
  reached,
  reachedExceptions,
  ...replay
] = results;
assert.deepEqual(JSON.parse(counts), [139, 668, 7, 0, 0]);
assert.deepEqual(
  [
    unverified,
    generation,
    exceptionGeneration,
    pauseGeneration,
    descendants,
    exceptionMode,
    foreignFrame,
    reached,
    reachedExceptions,
  ],
  Array(9).fill("true"),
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
