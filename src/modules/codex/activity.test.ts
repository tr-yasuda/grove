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

it("認証の自動再試行は一度だけ知らせ、最終的に拒否されたことも記録する", () => {
  const output: string[] = [];
  const activity = new TurnActivity((event) => output.push(event.text));
  const error = {
    message: "provider message",
    authenticationRejected: true as const,
  };
  activity.event("error", { error, willRetry: true });
  activity.event("error", { error, willRetry: true });
  expect(output).toEqual(["認証を拒否されたため、Codex が再試行します。"]);
  activity.event("error", { error, willRetry: false });
  expect(output).toHaveLength(2);
  expect(output[1]).toContain("codex login");
  expect(output.join("\n")).not.toContain("provider message");
});

it("途中経過のない回答とコマンドの結果を表示し、未確定の回答は表示しない", () => {
  const events: { kind: string; text: string }[] = [];
  const activity = new TurnActivity((event) => events.push(event));
  const response = { id: "a", type: "agentMessage", text: "承知しました" };
  activity.event("item/started", { item: response });
  activity.event("item/completed", { item: response });
  activity.event("item/started", {
    item: { id: "b", type: "commandExecution" },
  });
  activity.event("item/completed", {
    item: {
      id: "b",
      type: "commandExecution",
      status: "completed",
      exitCode: 0,
    },
  });
  activity.event("item/completed", {
    item: {
      id: "c",
      type: "commandExecution",
      status: "interrupted",
      exitCode: null,
      aggregatedOutput: "実行中の出力",
    },
  });
  expect(events).toEqual([
    { kind: "delta", text: "承知しました" },
    { kind: "delta", text: "\n\n" },
    { kind: "command", text: "コマンド" },
    { kind: "output", text: "完了\n終了コード 0" },
    { kind: "output", text: "中断\n実行中の出力" },
  ]);
});
