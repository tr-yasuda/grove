import assert from "node:assert/strict";
import {
  advanceTomcatWar,
  tomcatWarEvents,
  tomcatWarPhases,
} from "../src/modules/tomcatWar/contract.ts";
import { logger } from "../src/platform/logger.ts";
import {
  checkSafety,
  quintLines,
  testQuint,
  typecheckQuint,
} from "./quintCli.ts";

const model = "specs/TomcatWar.qnt";
typecheckQuint(model);
checkSafety(model);
testQuint(model);

const cases = tomcatWarPhases.flatMap((phase) =>
  tomcatWarEvents.flatMap((event) =>
    [false, true].map((current) => ({ phase, event, current })),
  ),
);
const results = quintLines(
  model + "::TomcatWar",
  ...cases.map(
    ({ phase, event, current }) =>
      `advance("${phase}", "${event}", ${current})`,
  ),
);
assert.deepEqual(
  results,
  cases.map(({ phase, event, current }) =>
    JSON.stringify(advanceTomcatWar(phase, event, current)),
  ),
);
logger.info(`Tomcat の状態遷移 ${results.length} 通りが一致しました。`);
