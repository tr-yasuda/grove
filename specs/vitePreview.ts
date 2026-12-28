import assert from "node:assert/strict";
import {
  advanceVitePreview,
  type VitePreviewEvent,
  type VitePreviewPhase,
} from "../src/modules/vitePreview/contract.ts";
import { logger } from "../src/platform/logger.ts";
import {
  checkSafety,
  quintLines,
  testQuint,
  typecheckQuint,
} from "./quintCli.ts";

const spec = "specs/VitePreview.qnt";
typecheckQuint(spec);
checkSafety(spec);
testQuint(spec);

const phases: VitePreviewPhase[] = [
  "idle",
  "starting",
  "ready",
  "stopping",
  "finished",
];
const events: VitePreviewEvent[] = ["start", "ready", "stop", "closed"];
const cases = phases.flatMap((phase) =>
  events.flatMap((event) =>
    [false, true].map((current) => ({ phase, event, current })),
  ),
);
const results = quintLines(
  spec + "::VitePreview",
  ...cases.map(
    ({ phase, event, current }) =>
      `advance("${phase}", "${event}", ${current})`,
  ),
);
assert.deepEqual(
  results,
  cases.map(({ phase, event, current }) =>
    JSON.stringify(advanceVitePreview(phase, event, current)),
  ),
);
logger.info(`Vite プレビューの状態遷移 ${results.length} 通りが一致しました。`);
