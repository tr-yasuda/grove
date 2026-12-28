import assert from "node:assert/strict";
import {
  advanceVitePreview,
  canReadVitePreviewException,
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

const flags = [false, true];
const sourceCases = phases.flatMap((phase) =>
  flags.flatMap((runMatches) =>
    flags.flatMap((exceptionMatches) =>
      flags.map((currentSource) => ({
        phase,
        runMatches,
        exceptionMatches,
        currentSource,
      })),
    ),
  ),
);
const sourceResults = quintLines(
  spec + "::VitePreview",
  ...sourceCases.map(
    ({ phase, runMatches, exceptionMatches, currentSource }) =>
      `canReadException("${phase}", ${runMatches}, ${exceptionMatches}, ${currentSource})`,
  ),
);
assert.deepEqual(
  sourceResults,
  sourceCases.map((input) =>
    JSON.stringify(canReadVitePreviewException(input)),
  ),
);
logger.info(
  `Vite プレビューの例外ソースの照合 ${sourceResults.length} 通りが一致しました。`,
);
