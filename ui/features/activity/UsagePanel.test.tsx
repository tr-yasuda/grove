// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, it, expect, vi } from "vitest";
import { UsagePanel } from "./UsagePanel.tsx";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("通知がない場合にゼロと表示せず、過去の使用率と観測日時を履歴から確認できる", async () => {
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
