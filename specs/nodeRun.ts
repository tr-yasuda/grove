import assert from "node:assert/strict";
import { logger } from "../src/platform/logger.ts";
import {
  advanceNodeRun,
  type NodeRunEvent,
  type NodeRunPhase,
} from "../src/modules/nodeRun/contract.ts";
import {
  typecheckQuint,
  checkSafety,
  quintLines,
  testQuint,
} from "./quintCli.ts";

const spec = "specs/NodeRun.qnt";
typecheckQuint(spec);
checkSafety(spec);
testQuint(spec);

const phases: NodeRunPhase[] = [
  "idle",
  "starting",
  "running",
  "paused",
  "moving",
  "stopping",
  "finished",
];
const events: NodeRunEvent[] = [
  "start",
  "ready",
  "pause",
  "move",
  "resume",
  "stop",
  "close",
];
const cases = phases.flatMap((phase) =>
  events.flatMap((event) =>
    [true, false].flatMap((current) =>
      [true, false].map((pauseMatches) => ({
        phase,
        event,
        current,
        pauseMatches,
      })),
    ),
  ),
);
const replay = quintLines(
  spec + "::NodeRun",
  ...cases.map(
    ({ phase, event, current, pauseMatches }) =>
      `advance("${phase}", ${current}, ${pauseMatches}, "${event}")`,
  ),
);
assert.equal(replay.length, cases.length);
cases.forEach(({ phase, event, current, pauseMatches }, index) => {
  assert.equal(
    JSON.stringify(advanceNodeRun(phase, current, pauseMatches, event)),
    replay[index],
    JSON.stringify({ phase, event, current, pauseMatches }),
  );
});
logger.info(
  `Node.js の実行の初期停止、再開、終了と旧世代の通知を含む ${replay.length} 通りが一致`,
);
