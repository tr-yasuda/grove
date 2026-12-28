// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, it, expect, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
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

it("解析に失敗しても開き直せ、表示上限と途中を省略した参照を確認できる", async () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const pending = deferred<void>();
  const coverage = { skipped: 0, parseErrors: 0, unresolved: 0 };
  const baseStats = {
    parsed: 100,
    omitted: 0,
    unresolved: 0,
    total: 0,
    direct: 0,
    tests: 0,
    results: [],
  };
  const stale = deferred<void>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(() =>
      stale.promise.then(() => {
        throw Error("stale comparison");
      }),
    )
    .mockImplementationOnce(() =>
      pending.promise.then(() => {
        throw Error("read failed");
      }),
    )
    .mockResolvedValueOnce({
      changed: 2,
      base: "old",
      target: "new",
      previous: baseStats,
      current: {
        ...baseStats,
        total: 5,
        direct: 1,
        results: [
          {
            path: "consumer.ts",
            via: "source.ts",
            distance: 1,
            line: 8,
            test: false,
          },
        ],
      },
      cycles: {
        resolved: { total: 0, paths: [] },
        introduced: {
          total: 2,
          paths: [
            {
              omittedSteps: 10,
              steps: [
                { from: "first.ts", to: "second.ts", line: 2 },
                { from: "last.ts", to: "first.ts", line: 1 },
              ],
            },
          ],
        },
        previous: coverage,
        current: coverage,
      },
    });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<ImpactPanel session="s" base="old" target="new" />);
  const trigger = screen.getByRole("button", { name: "影響範囲" });
  const dismiss = () =>
    user.click(screen.getAllByRole("button", { name: "閉じる" }).at(-1)!);
  await user.click(trigger);
  expect(screen.getByText("保存した版の参照を解析中…")).toBeTruthy();
  await dismiss();
  await user.click(trigger);
  await act(async () => stale.resolve());
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => pending.resolve());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Error: read failed",
  );
  await dismiss();
  await user.click(trigger);
  const current = within(await screen.findByRole("region", { name: "比較先" }));
  expect(current.getByText(/表示上限（テスト優先） 1/)).toBeTruthy();
  expect(current.getByText("consumer.ts:8")).toBeTruthy();
  await user.click(current.getByRole("checkbox", { name: "テスト候補のみ" }));
  expect(
    current.getByText("該当する参照を検出できませんでした。"),
  ).toBeTruthy();
  expect(current.queryByText("consumer.ts:8")).toBeNull();
  const added = within(
    screen.getByRole("region", { name: "追加された循環参照" }),
  );
  expect(added.getByText("表示件数 1 / 2")).toBeTruthy();
  expect(added.getByText("10 件の途中の参照を省略")).toBeTruthy();
  expect(screen.queryByText("一部の参照を確認できませんでした。")).toBeNull();
  expect(invoke.mock.calls).toEqual(
    Array.from({ length: 3 }, () => ["impact", "s", "old", "new"]),
  );
});
