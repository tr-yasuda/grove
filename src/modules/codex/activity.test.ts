import { it, expect } from "vitest";
import { TurnActivity } from "./activity.ts";

it("コマンド出力を切り詰めるときにUnicodeのコードポイントを分割しない", () => {
  const limit = 32_768;
  const output: string[] = [];
  const activity = new TurnActivity((event) => output.push(event.text));
  for (const suffix of [limit - 2, limit - 1, limit]) {
    activity.event("item/completed", {
      item: {
        id: "command",
        type: "commandExecution",
        aggregatedOutput: `🌱${"a".repeat(suffix)}`,
      },
    });
  }
  expect(output).toEqual([
    `🌱${"a".repeat(limit - 2)}`,
    `…\n${"a".repeat(limit - 1)}`,
    `…\n${"a".repeat(limit)}`,
  ]);
});
