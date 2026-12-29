// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { JfrResult } from "../../../src/modules/jfr/profile.ts";
import { deferred } from "../../../test/deferred.ts";
import { JfrView } from "./JfrView.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function recording(
  samples: number,
  self: number,
  inclusive = self,
): Extract<JfrResult, { kind: "analyzed" }> {
  return {
    kind: "analyzed",
    recordingName: "cpu.jfr",
    profile: {
      samples,
      missingStacks: 3,
      truncatedStacks: 2,
      dataLossEvents: 1,
      methodCount: 1,
      pathCount: 0,
      threadCount: 0,
      methods: [
        { name: "app.Task.run", descriptor: "()V", self, inclusive, lines: [] },
      ],
      paths: [],
      threads: [],
    },
  };
}

test("2件目を明示して選ぶと各記録の母数から構成比の差を表示する", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(recording(100, 40))
    .mockResolvedValueOnce(recording(200, 60));
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<JfrView session="java" />);

  await user.click(
    await screen.findByRole("button", { name: "記録を選んで分析" }),
  );
  expect(
    screen.queryByRole("region", { name: "実行サンプルの比較" }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: "比較する記録を選ぶ" }));
  expect(
    invoke.mock.calls.map(([method, session]) => [method, session]),
  ).toEqual([
    ["chooseJfr", "java"],
    ["chooseJfr", "java"],
  ]);
  expect(invoke.mock.calls[0][2]).not.toBe(invoke.mock.calls[1][2]);

  const comparison = await screen.findByRole("region", {
    name: "実行サンプルの比較",
  });
  const row = within(comparison).getByRole("row", { name: /app\.Task\.run/ });
  expect(within(row).getByText("40%")).toBeDefined();
  expect(within(row).getByText("30%")).toBeDefined();
  expect(within(row).getByText("−10 ポイント")).toBeDefined();
});

test("同名記録を見分けて品質を読み、経路内件数を選び全件から記述子で検索する", async () => {
  const base = recording(100, 40, 50);
  const next = recording(200, 60, 120);
  next.profile.missingStacks = 8;
  next.profile.truncatedStacks = 4;
  next.profile.dataLossEvents = 0;
  base.profile.methods.push(
    ...Array.from({ length: 32 }, (_value, index) => ({
      name: `app.Task.helper${index}`,
      descriptor: "()V",
      self: 1,
      inclusive: 1,
      lines: [],
    })),
    {
      name: "app.Task.run",
      descriptor: "(I)V",
      self: 0,
      inclusive: 1,
      lines: [],
    },
  );
  base.profile.methodCount = base.profile.methods.length;
  next.profile.methods.push({
    name: "app.Task.added",
    descriptor: "()J",
    self: 70,
    inclusive: 70,
    lines: [],
  });
  next.profile.methodCount = next.profile.methods.length;
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(base)
    .mockResolvedValueOnce(next);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<JfrView session="java" />);
  await user.click(
    await screen.findByRole("button", { name: "記録を選んで分析" }),
  );
  await user.click(screen.getByRole("button", { name: "比較する記録を選ぶ" }));

  const result = within(
    await screen.findByRole("region", { name: "実行サンプルの比較" }),
  );
  const baseline = within(result.getByRole("region", { name: "基準記録" }));
  const comparison = within(result.getByRole("region", { name: "比較記録" }));
  expect(baseline.getByText("cpu.jfr")).toBeDefined();
  expect(comparison.getByText("cpu.jfr")).toBeDefined();
  expect(
    baseline.getAllByRole("definition").map((value) => value.textContent),
  ).toEqual(["100", "3", "2", "1"]);
  expect(
    comparison.getAllByRole("definition").map((value) => value.textContent),
  ).toEqual(["200", "8", "4", "0"]);
  expect(result.getByText(/負荷と記録条件は照合していません/)).toBeDefined();
  const added = within(result.getByRole("row", { name: /app\.Task\.added/ }));
  expect(added.getByText("未観測")).toBeDefined();
  expect(added.getByText("35%")).toBeDefined();
  expect(added.getByText("+35 ポイント")).toBeDefined();

  await user.click(result.getByRole("button", { name: "経路内" }));
  const shared = within(
    result.getByRole("row", { name: /app\.Task\.run\(\)V/ }),
  );
  expect(shared.getByText("50%")).toBeDefined();
  expect(shared.getByText("60%")).toBeDefined();
  expect(shared.getByText("+10 ポイント")).toBeDefined();
  await user.click(result.getByRole("button", { name: "次のページ" }));
  expect(result.getByText("31–35 / 35 件")).toBeDefined();
  await user.click(result.getByRole("button", { name: "前のページ" }));
  expect(result.getByText("1–30 / 35 件")).toBeDefined();

  const query = result.getByRole("searchbox", { name: "メソッドを検索" });
  await user.type(query, "(I)V");
  expect(result.getAllByRole("row")).toHaveLength(2);
  expect(result.getByRole("status").textContent).toBe("1 件");
  const overload = within(
    result.getByRole("row", { name: /app\.Task\.run\(I\)V/ }),
  );
  expect(overload.getByText("1%")).toBeDefined();
  expect(overload.getByText("未観測")).toBeDefined();
  await user.click(result.getByRole("button", { name: "先頭" }));
  expect(overload.getByText("0%")).toBeDefined();
  expect(overload.getByText("0 ポイント")).toBeDefined();
  await user.type(query, "不存在");
  expect(result.getByText("一致するメソッドがありません。")).toBeDefined();
  expect(result.queryByRole("table")).toBeNull();

  await user.click(screen.getByRole("button", { name: "基準の分析に戻る" }));
  expect(
    screen.queryByRole("region", { name: "実行サンプルの比較" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "メソッド 34" })).toBeDefined();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "比較する記録を選ぶ" }),
  );
});

test.each([
  [0, 0],
  [4, 4],
])(
  "比較記録が %i 件で Java スタックが読めないときは記録内訳だけ示す",
  async (samples, missing) => {
    const next = recording(samples, 0);
    next.profile.missingStacks = missing;
    next.profile.methods = [];
    next.profile.methodCount = 0;
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(recording(100, 40))
      .mockResolvedValueOnce(next);
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    render(<JfrView session="java" />);
    await user.click(
      await screen.findByRole("button", { name: "記録を選んで分析" }),
    );
    await user.click(
      screen.getByRole("button", { name: "比較する記録を選ぶ" }),
    );

    const result = within(
      await screen.findByRole("region", { name: "実行サンプルの比較" }),
    );
    expect(result.getByRole("region", { name: "基準記録" })).toBeDefined();
    expect(result.getByRole("region", { name: "比較記録" })).toBeDefined();
    expect(
      result.getByText(/両方の記録に読み取れる Java スタックが必要/),
    ).toBeDefined();
    expect(result.queryByRole("table")).toBeNull();
    expect(result.queryByRole("searchbox")).toBeNull();
  },
);

test("比較先の選択中と読み取りに失敗した後も検索とページを保ち、成功後だけ記録を切り替える", async () => {
  const base = recording(100, 40);
  const next = { ...recording(200, 60), recordingName: "比較先.jfr" };
  next.profile.methods.push(
    ...Array.from({ length: 32 }, (_value, index) => ({
      name: `app.Task.helper${String(index).padStart(2, "0")}`,
      descriptor: "()V",
      self: 1,
      inclusive: 1,
      lines: [],
    })),
  );
  next.profile.methodCount = next.profile.methods.length;
  const cancelled = deferred<JfrResult>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ kind: base.kind, profile: base.profile })
    .mockResolvedValueOnce(next)
    .mockReturnValueOnce(cancelled.promise)
    .mockResolvedValueOnce({ kind: "invalid" })
    .mockResolvedValueOnce({ kind: "changed" })
    .mockResolvedValueOnce({
      ...recording(100, 70),
      recordingName: "次の比較先.jfr",
    });
  vi.stubGlobal("grove", { invoke });
  const onOpened = vi.fn();
  const user = userEvent.setup();
  render(<JfrView session="java" path="logs/基準.jfr" onOpened={onOpened} />);
  await user.click(await screen.findByRole("button", { name: "分析する" }));
  const choose = screen.getByRole("button", { name: "比較する記録を選ぶ" });

  await user.click(choose);
  expect(screen.getByText("logs/基準.jfr")).toBeDefined();
  expect(screen.getByText("比較先.jfr")).toBeDefined();
  expect(invoke.mock.calls[1].slice(0, 2)).toEqual(["chooseJfr", "java"]);
  const comparison = screen.getByRole("region", { name: "実行サンプルの比較" });
  const view = within(comparison);
  const search = view.getByRole<HTMLInputElement>("searchbox", {
    name: "メソッドを検索",
  });
  await user.click(view.getByRole("button", { name: "経路内" }));
  await user.type(search, "helper");
  await user.click(view.getByRole("button", { name: "次のページ" }));

  function expectPreviousComparison() {
    expect(screen.getByRole("region", { name: "実行サンプルの比較" })).toBe(
      comparison,
    );
    expect(view.getByText("比較先.jfr")).toBeDefined();
    expect(search.value).toBe("helper");
    expect(
      view.getByRole("button", { name: "経路内" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(view.getByRole("status").textContent).toBe("31–32 / 32 件");
    expect(view.getByRole("row", { name: /helper31/ })).toBeDefined();
  }

  await user.click(choose);
  expectPreviousComparison();
  await act(async () => cancelled.resolve({ kind: "cancelled" }));
  expect(
    screen.getByText(/分析を中断しました。.*前回の比較結果を表示しています/),
  ).toBeDefined();
  expectPreviousComparison();

  await user.click(choose);
  expect(screen.getByRole("alert").textContent).toMatch(
    /JFR 記録を読み取れませんでした。.*前回の比較結果を表示しています/,
  );
  expectPreviousComparison();

  await user.click(choose);
  expect(screen.getByRole("alert").textContent).toMatch(
    /^JFR ファイルを開けませんでした。書き出し済みの \.jfr ファイルが保存先にあることを確認して開き直してください。.*シンボリックリンクやハードリンク.*前回の比較結果を表示しています/,
  );
  expectPreviousComparison();

  await user.click(choose);
  expect(screen.getByText("次の比較先.jfr", { exact: true })).toBeDefined();
  expect(screen.queryByText("比較先.jfr", { exact: true })).toBeNull();
  const updated = within(
    screen.getByRole("region", { name: "実行サンプルの比較" }),
  );
  expect(updated.getByRole<HTMLInputElement>("searchbox").value).toBe("");
  expect(updated.getByText("+30 ポイント")).toBeDefined();
  expect(onOpened).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(choose);
});

test("比較の中断を一度だけ送り、中断後の成功応答を表示しない", async () => {
  const next = deferred<JfrResult>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(recording(100, 40))
    .mockResolvedValueOnce({
      ...recording(200, 60),
      recordingName: "比較先.jfr",
    })
    .mockReturnValueOnce(next.promise)
    .mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const { unmount } = render(<JfrView session="java" />);
  const base = await screen.findByRole("button", { name: "記録を選んで分析" });
  await user.click(base);
  await user.click(screen.getByRole("button", { name: "比較する記録を選ぶ" }));
  await user.click(screen.getByRole("button", { name: "比較する記録を選ぶ" }));
  expect(base.getAttribute("aria-disabled")).toBe("true");
  await user.click(base);
  expect(invoke).toHaveBeenCalledTimes(3);

  const cancel = screen.getByRole("button", { name: "比較の分析を中断" });
  await user.click(cancel);
  await user.click(cancel);
  expect(invoke.mock.calls.slice(3)).toEqual([
    ["cancelJfrAnalysis", "java", invoke.mock.calls[2][2]],
  ]);
  await act(async () =>
    next.resolve({ ...recording(120, 60), recordingName: "中断した.jfr" }),
  );
  expect(
    screen.getByText(/分析を中断しました。.*前回の比較結果を表示しています/),
  ).toBeDefined();
  expect(screen.getByText("比較先.jfr", { exact: true })).toBeDefined();
  expect(screen.queryByText("中断した.jfr")).toBeNull();

  const pending = deferred<JfrResult>();
  invoke.mockReturnValueOnce(pending.promise);
  await user.click(screen.getByRole("button", { name: "比較する記録を選ぶ" }));
  await user.click(screen.getByRole("button", { name: "比較の分析を中断" }));
  unmount();
  expect(invoke.mock.calls.slice(5)).toEqual([
    ["cancelJfrAnalysis", "java", invoke.mock.calls[4][2]],
  ]);
  pending.resolve({ kind: "cancelled" });
});

test("セッションを切り替えた後に前の記録の比較結果が届いても混在しない", async () => {
  const pending = deferred<JfrResult>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(recording(100, 40))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({
      ...recording(24, 12),
      recordingName: "current.jfr",
    });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = render(<JfrView session="java" />);
  await user.click(
    await screen.findByRole("button", { name: "記録を選んで分析" }),
  );
  await user.click(screen.getByRole("button", { name: "比較する記録を選ぶ" }));
  view.rerender(<JfrView session="other" />);
  expect(invoke).toHaveBeenCalledWith(
    "cancelJfrAnalysis",
    "java",
    invoke.mock.calls[1][2],
  );
  await user.click(
    await screen.findByRole("button", { name: "記録を選んで分析" }),
  );
  await act(async () =>
    pending.resolve({ ...recording(200, 60), recordingName: "stale.jfr" }),
  );
  expect(screen.queryByText("stale.jfr")).toBeNull();
  expect(
    screen.queryByRole("region", { name: "実行サンプルの比較" }),
  ).toBeNull();
  expect(screen.getByText("current.jfr")).toBeDefined();
  expect(
    within(screen.getByRole("row", { name: /app\.Task\.run/ })).getByText(
      "50%",
    ),
  ).toBeDefined();
});

test("新しい比較先の読み取り中に基準へ戻ると要求を中断し、後から結果が届いても基準を表示し続ける", async () => {
  const pending = deferred<JfrResult>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(recording(100, 40))
    .mockResolvedValueOnce(recording(200, 60))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<JfrView session="java" />);
  await user.click(
    await screen.findByRole("button", { name: "記録を選んで分析" }),
  );
  const choose = screen.getByRole("button", { name: "比較する記録を選ぶ" });
  await user.click(choose);
  await user.click(choose);
  await user.click(screen.getByRole("button", { name: "基準の分析に戻る" }));
  expect(invoke.mock.calls[3]).toEqual([
    "cancelJfrAnalysis",
    "java",
    invoke.mock.calls[2][2],
  ]);
  expect(document.activeElement).toBe(choose);
  await act(async () => pending.resolve(recording(120, 50)));
  expect(
    screen.queryByRole("region", { name: "実行サンプルの比較" }),
  ).toBeNull();
  expect(
    within(screen.getByRole("row", { name: /app\.Task\.run/ })).getByText(
      "40%",
    ),
  ).toBeDefined();
});
