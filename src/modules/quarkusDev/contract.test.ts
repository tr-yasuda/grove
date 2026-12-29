import { expect, test } from "vitest";
import { advanceQuarkusDev } from "./contract.ts";

test("以前の実行の片付け通知で現在の実行を停止済みにしない", () => {
  expect(advanceQuarkusDev("running", "clean", false, true)).toBe("running");
});

test("実行中のプロセスがあるときは新しい開始要求で状態を上書きしない", () => {
  expect(advanceQuarkusDev("running", "reserve", true, true)).toBe("running");
});

test("起動確認と一致しない通知では実行中に進めない", () => {
  expect(advanceQuarkusDev("starting", "spawn", true, false)).toBe("starting");
});

test("停止済みの実行への停止要求は状態を変えない", () => {
  expect(advanceQuarkusDev("stopped", "stop", true, true)).toBe("stopped");
});

test("片付けを確認できた通知でだけ停止済みに進む", () => {
  const unconfirmed = advanceQuarkusDev("stopping", "clean", true, false);
  expect(unconfirmed).toBe("stopping");
  expect(advanceQuarkusDev(unconfirmed, "clean", true, true)).toBe("stopped");
});
