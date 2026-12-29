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

it.each([false, true])(
  "選び直した参照行へ古い応答を反映しない（古い要求の失敗 %s）",
  async (rejectStale) => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const user = userEvent.setup();
    const coverage = { skipped: 0, parseErrors: 0, unresolved: 0 };
    const status = {
      parsed: 3,
      omitted: 0,
      unresolved: 0,
      total: 2,
      direct: 1,
      tests: 1,
      results: [
        {
          path: "check.test.ts",
          via: "relay.ts",
          distance: 2,
          test: true,
          line: 1,
        },
        { path: "relay.ts", via: "core.ts", distance: 1, test: false, line: 1 },
      ],
      links: [
        {
          path: "check.test.ts",
          via: "relay.ts",
          line: 1,
          referenceLine: 1,
          sourceVersion: "a".repeat(64),
        },
        {
          path: "relay.ts",
          via: "core.ts",
          line: 1,
          referenceLine: 3,
          sourceVersion: "b".repeat(64),
        },
      ],
    };
    const pending = deferred<void>();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        changed: 1,
        base: "old",
        target: "new",
        previous: status,
        current: status,
        cycles: {
          introduced: { total: 0, paths: [] },
          resolved: { total: 0, paths: [] },
          previous: coverage,
          current: coverage,
        },
      })
      .mockImplementationOnce(() =>
        pending.promise.then(() => {
          if (rejectStale) throw Error("古い参照行");
          return [{ number: 1, text: "古い参照行" }];
        }),
      )
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Error("Git read failed"))
      .mockResolvedValueOnce([
        { number: 2, text: "// context\u2028same line" },
        { number: 3, text: 'import "./core.js";' },
      ]);
    vi.stubGlobal("grove", { invoke });
    render(<ImpactPanel session="s" base="old" target="new" />);
    await user.click(screen.getByRole("button", { name: "影響範囲" }));
    const current = within(
      await screen.findByRole("region", { name: "比較先" }),
    );
    await user.click(current.getByRole("button", { name: "check.test.ts:1" }));
    const route = within(screen.getByRole("dialog", { name: "参照経路" }));
    await user.click(
      route.getByRole("button", { name: "check.test.ts の1行目" }),
    );
    expect(route.getByText("参照行を読み込み中…")).toBeTruthy();
    const relay = route.getByRole("button", { name: "relay.ts の3行目" });
    expect(route.getByText("宣言は1行目")).toBeTruthy();
    for (let attempt = 0; attempt < 2; attempt++) {
      await user.click(relay);
      expect((await route.findByRole("alert")).textContent).toContain(
        "影響範囲を開き直してください。",
      );
      await user.click(relay);
    }
    await user.click(relay);
    expect(await route.findByText('3 import "./core.js";')).toBeTruthy();
    expect(route.getByText("2 // context\\u2028same line")).toBeTruthy();
    await act(async () => pending.resolve());
    expect(route.queryByText(/古い参照行/)).toBeNull();
    expect(route.queryByRole("alert")).toBeNull();
    expect(route.getByText('3 import "./core.js";')).toBeTruthy();
    expect(invoke.mock.calls.at(-1)).toEqual([
      "impactSource",
      "s",
      "new",
      "relay.ts",
      3,
      "b".repeat(64),
    ]);
  },
);
