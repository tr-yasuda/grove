import { expect, test } from "vitest";
import { advanceTomcatWar } from "./contract.ts";

test("古い終了通知と停止中に届いたデプロイ通知で別の実行を進めない", () => {
  expect(advanceTomcatWar("deployed", "clean", false)).toBe("deployed");
  expect(advanceTomcatWar("stopping", "deploy", true)).toBe("stopping");
  expect(advanceTomcatWar("stopping", "start", true)).toBe("stopping");
  expect(advanceTomcatWar("stopped", "stop", true)).toBe("stopped");
});
