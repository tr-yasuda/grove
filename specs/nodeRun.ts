import assert from "node:assert/strict";
import { logger } from "../src/platform/logger.ts";
import { replayScriptConfirmations } from "./nodeRunApprovals.ts";
import {
  advanceNodeRun,
  canSignalScriptGroup,
  profileOnClose,
  type NodeRunOptions,
  type NodeRunEvent,
  type NodeRunPhase,
  type ScriptGroupSignal,
  type ScriptStopTrigger,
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

const flags = [false, true];
const closures = (
  ["run", "debug", "cpu"] satisfies NodeRunOptions["mode"][]
).flatMap((mode) =>
  flags.flatMap((current) =>
    flags.flatMap((cancelled) =>
      flags.flatMap((signalled) =>
        flags.map((captured) => ({
          mode,
          current,
          cancelled,
          signalled,
          captured,
        })),
      ),
    ),
  ),
);
const profileReplay = quintLines(
  spec + "::NodeRun",
  ...closures.map(
    ({ mode, current, cancelled, signalled, captured }) =>
      `profileOnClose("${mode}", ${current}, ${cancelled}, ${signalled}, ${captured})`,
  ),
);
assert.equal(profileReplay.length, closures.length);
closures.forEach(({ mode, current, cancelled, signalled, captured }, index) =>
  assert.equal(
    JSON.stringify(
      profileOnClose(mode, current, cancelled, signalled, captured),
    ),
    profileReplay[index],
    JSON.stringify(closures[index]),
  ),
);
logger.info(`Node.js CPU 計測の終了条件 ${profileReplay.length} 通りが一致`);

const confirmationReplay = quintLines(
  spec + "::NodeRun",
  'confirmationReply("none", 1, 1)',
  'confirmationReply("pending", 1, 2)',
  'confirmationReply("pending", 2, 2)',
  'confirmationReply("pending", 4, 5)',
  'confirmationReply("pending", 5, 5)',
).map((reply) => JSON.parse(reply) as unknown);
await replayScriptConfirmations(confirmationReplay);
logger.info(
  `実作業ツリーでスクリプトの確認に対する応答 ${confirmationReplay.length} 通りが一致`,
);

const stopReplay = ([false, true] as const).flatMap((leaderExited) =>
  (["untried", "denied", "complete"] satisfies ScriptGroupSignal[]).flatMap(
    (signal) =>
      (["request", "exit"] satisfies ScriptStopTrigger[]).map((trigger) => ({
        leaderExited,
        signal,
        trigger,
      })),
  ),
);
const stopReplayExpected = quintLines(
  spec + "::NodeRun",
  ...stopReplay.map(
    ({ leaderExited, signal, trigger }) =>
      `canSignalScriptGroup(${leaderExited}, "${signal}", "${trigger}")`,
  ),
);
assert.deepEqual(
  stopReplay.map(({ leaderExited, signal, trigger }) =>
    JSON.stringify(canSignalScriptGroup(leaderExited, signal, trigger)),
  ),
  stopReplayExpected,
);
logger.info(
  `スクリプトの停止信号と終了再確認の条件 ${stopReplay.length} 通りが一致`,
);
