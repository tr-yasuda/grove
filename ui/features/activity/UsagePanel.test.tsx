// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import type { Usage } from "../../../src/modules/codex/usage.ts";
import { UsagePanel } from "./UsagePanel.tsx";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
it("通知がない場合にゼロと表示せず、過去の使用率と観測日時を履歴から確認できる", async () => {
  const user = userEvent.setup();
  const invoke = vi.fn().mockResolvedValue({
    entries: [
      {
        seq: 12,
        method: "account/rateLimits/updated",
        observed: 1000,
        usage: {
          quotas: [
            {
              id: "codex",
              primary: {
                usedPercent: 101,
                observedAt: 1000,
                resetsAt: 1800000000,
              },
            },
          ],
        },
      },
    ],
  });
  vi.stubGlobal("grove", { invoke });
  render(<UsagePanel session="A" />);
  const trigger = screen.getByRole("button", { name: "Codex の利用量" });
  expect(trigger.textContent).toContain("不明");
  await user.click(trigger);
  expect(invoke).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "利用履歴" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "usageHistory",
    "A",
    undefined,
  );
  await user.click(await screen.findByRole("button", { name: /#12/ }));
  expect(screen.getByText(/101% 使用/)).toBeTruthy();
  expect(
    screen.getByRole("progressbar", { name: "主枠" }).getAttribute("value"),
  ).toBe("100");
  await user.click(screen.getByRole("button", { name: "最新に戻る" }));
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("前の履歴の取得に失敗しても最新と選択済みの測定値を混ぜず、再試行できる", async () => {
  const user = userEvent.setup();
  const breakdown = {
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
  const usage = {
    quotas: [],
    tokens: {
      total: { ...breakdown, totalTokens: 100, inputTokens: 53 },
      last: { ...breakdown, totalTokens: 10, inputTokens: 2 },
      observedAt: 1_700_000_000_000,
      modelContextWindow: 1_000,
    },
  } satisfies Usage;
  const sample = {
    seq: 12,
    method: "thread/tokenUsage/updated",
    observed: 1_600_000_000_000,
    usage: {
      quotas: [
        {
          id: "codex",
          primary: {
            usedPercent: 25,
            observedAt: 1_600_000_000_000,
            windowDurationMins: 300,
          },
        },
      ],
      tokens: {
        total: { ...breakdown, totalTokens: 0, inputTokens: 0 },
        last: { ...breakdown, totalTokens: 0, inputTokens: 0 },
        observedAt: 1_600_000_000_000,
        modelContextWindow: null,
      },
    },
  };
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({ entries: [sample], next: 12 })
    .mockRejectedValueOnce(Error("history unavailable"))
    .mockResolvedValueOnce({ entries: [] });
  vi.stubGlobal("grove", { invoke });
  render(<UsagePanel session="orders" usage={usage} />);
  const panel = () =>
    within(screen.getByRole("dialog", { name: "Codex の利用量" }));
  const cellsFor = (row: RegExp) =>
    within(panel().getByRole("row", { name: row }))
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
  const trigger = screen.getByRole("button", { name: "Codex の利用量" });
  await user.click(trigger);
  expect(cellsFor(/^合計 /)).toEqual(["100", "10"]);
  await user.click(panel().getByRole("button", { name: "利用履歴" }));
  await user.click(
    await panel().findByRole("button", { name: /#12.*トークン 0/ }),
  );
  expect(cellsFor(/^合計 /)).toEqual(["0", "0"]);
  expect(cellsFor(/^キャッシュ書き込み /)).toEqual(["不明", "不明"]);
  expect(panel().getByText(/300分枠.*リセット予定 不明/)).toBeDefined();
  expect(
    panel().getByRole("progressbar", { name: "主枠" }).getAttribute("value"),
  ).toBe("25");
  const older = panel().getByRole("button", { name: "さらに前の記録" });
  await user.click(older);
  expect(invoke).toHaveBeenLastCalledWith("usageHistory", "orders", 12);
  expect((await panel().findByRole("alert")).textContent).toContain(
    "利用履歴を取得できません",
  );
  expect(cellsFor(/^合計 /)).toEqual(["0", "0"]);
  await user.click(older);
  expect(panel().getByText("記録はありません。")).toBeDefined();
  expect(panel().queryByRole("alert")).toBeNull();
  await user.click(panel().getByText("閉じる"));
  await user.click(trigger);
  expect(cellsFor(/^合計 /)).toEqual(["100", "10"]);
});
