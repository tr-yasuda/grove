// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, it, expect, vi } from "vitest";
import { ImpactPanel } from "./ImpactPanel.tsx";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
it("影響範囲のテスト候補だけを版ごとに絞り込み、閉じたらフォーカスが戻る", async () => {
  const user = userEvent.setup();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const common = {
    parsed: 4,
    omitted: 1,
    unresolved: 2,
    total: 2,
    direct: 1,
    tests: 1,
    results: [
      { path: "helper.ts", via: "core.ts", distance: 1, test: false, line: 2 },
      {
        path: "helper.test.ts",
        via: "helper.ts",
        distance: 2,
        test: true,
        line: 1,
      },
    ],
  };
  const invoke = vi.fn().mockResolvedValue({
    changed: 1,
    base: "old",
    target: "new",
    previous: common,
    current: common,
    cycles: {
      introduced: {
        total: 1,
        paths: [
          {
            steps: [
              { from: "core.ts", to: "helper.ts", line: 3 },
              { from: "helper.ts", to: "core.ts", line: 2 },
            ],
            omittedSteps: 0,
          },
        ],
      },
      resolved: { total: 0, paths: [] },
      previous: { skipped: 0, parseErrors: 1, unresolved: 0 },
      current: { skipped: 1, parseErrors: 0, unresolved: 0 },
    },
  });
  vi.stubGlobal("grove", { invoke });
  render(<ImpactPanel session="s" base="old" target="new" />);
  const trigger = screen.getByRole("button", { name: "影響範囲" });
  await user.click(trigger);
  const current = within(await screen.findByRole("region", { name: "比較先" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("impact", "s", "old", "new");
  expect(current.getByText(/省略 1/)).toBeTruthy();
  const cycles = within(
    screen.getByRole("region", { name: "循環するソース参照" }),
  );
  expect(cycles.getByText("一部の参照を確認できませんでした。")).toBeTruthy();
  expect(
    cycles
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-label")),
  ).toEqual(["解消された循環参照", "追加された循環参照"]);
  const introduced = within(
    cycles.getByRole("region", { name: "追加された循環参照" }),
  );
  expect(introduced.getByText("core.ts:3")).toBeTruthy();
  expect(introduced.getByText("helper.ts:2")).toBeTruthy();
  const resolved = within(
    cycles.getByRole("region", { name: "解消された循環参照" }),
  );
  expect(resolved.getByText(/構文解析失敗 1/)).toBeTruthy();
  expect(resolved.getByText("確認できた参照はありません。")).toBeTruthy();
  await user.click(current.getByRole("checkbox"));
  expect(current.queryByText("helper.ts:2")).toBeNull();
  expect(current.getByText("helper.test.ts:1")).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "比較元" })).getByText(
      "helper.ts:2",
    ),
  ).toBeTruthy();
  await user.click(screen.getAllByRole("button", { name: "閉じる" }).at(-1)!);
  expect(document.activeElement).toBe(trigger);
});
