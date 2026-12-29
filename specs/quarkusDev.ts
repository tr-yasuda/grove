import assert from "node:assert/strict";
import {
  advanceQuarkusDev,
  quarkusDevEvents,
  quarkusDevPhases,
} from "../src/modules/quarkusDev/contract.ts";
import { logger } from "../src/platform/logger.ts";
import {
  checkSafety,
  quintLines,
  testQuint,
  typecheckQuint,
} from "./quintCli.ts";

const model = "specs/QuarkusDev.qnt";
typecheckQuint(model);
checkSafety(model);
testQuint(model);

const cases = quarkusDevPhases.flatMap((phase) =>
  quarkusDevEvents.flatMap((event) =>
    [false, true].flatMap((current) =>
      [false, true].map((verified) => ({ phase, event, current, verified })),
    ),
  ),
);
const results = quintLines(
  model + "::QuarkusDev",
  ...cases.map(
    ({ phase, event, current, verified }) =>
      `advance("${phase}", "${event}", ${current}, ${verified})`,
  ),
);
assert.deepEqual(
  results,
  cases.map(({ phase, event, current, verified }) =>
    JSON.stringify(advanceQuarkusDev(phase, event, current, verified)),
  ),
);
logger.info(
  `Quarkus 開発プロセスの状態遷移 ${results.length} 通りが一致しました。`,
);
