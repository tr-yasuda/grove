// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { CompareJobs } from "./CompareJobs.tsx";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("比較は明示操作で1組だけ実行し、結果を左右の版に対応付ける", async () => {
  const points = [
    { rev: "new", label: "After", time: 2 },
    { rev: "old", label: "Before", time: 1 },
  ];
  const selected = { key: "key", command: "make test", group: "make" };
  let started = false;
  const invoke = vi.fn(async (key: string) => {
    if (key === "compareJobs") {
      started = true;
      return "pair";
    }
    if (!started) return [];
    return ["old", "new"].map((target, side) => ({
      child: target,
      batch: "pair",
      created: 1,
      output: target + " text",
      target,
      name: "test " + side,
      command: "make test",
      side,
      state: "failed",
    }));
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <CompareJobs
      source="source"
      points={points}
      selected={selected}
      disabled={false}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "2つの版で挙動を比較" }));
  const run = screen.getByRole("button", { name: "2つの版で実行" });
  await waitFor(() => expect(run.hasAttribute("disabled")).toBe(false));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("jobComparisons", "source");
  fireEvent.click(run);
  expect(
    (await screen.findByRole("region", { name: "test 0" })).textContent,
  ).toContain("old text");
  expect(screen.getByRole("region", { name: "test 1" }).textContent).toContain(
    "new text",
  );
  expect(invoke).toHaveBeenCalledWith(
    "compareJobs",
    "source",
    "old",
    "new",
    "key",
  );
});

const point = (rev: string, time: number) => ({ rev, time, label: "Snapshot" });
const older = point("older", 1);
const newer = point("newer", 2);
const newest = point("newest", 3);
const comparisonProps = {
  source: "source",
  selected: { key: "key", command: "make test", group: "make" },
  disabled: false,
};
it.each([0, 1])(
  "チェックポイントが%d件で開いても、取得後の既定の版を表示通りに実行できる",
  async (count) => {
    const invoke = vi.fn().mockResolvedValue([]);
    vi.stubGlobal("grove", { invoke });
    const view = render(
      <CompareJobs {...comparisonProps} points={[older].slice(0, count)} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "2つの版で挙動を比較" }),
    );
    expect(screen.getByText(/異なる版が2つ必要/)).toBeTruthy();
    view.rerender(
      <CompareJobs {...comparisonProps} points={[newer, newer, older]} />,
    );
    const run = screen.getByRole("button", { name: "2つの版で実行" });
    await waitFor(() => expect(run.hasAttribute("disabled")).toBe(false));
    expect(screen.getByRole("combobox", { name: "A" })).toHaveProperty(
      "value",
      "older",
    );
    expect(screen.getByRole("combobox", { name: "B" })).toHaveProperty(
      "value",
      "newer",
    );
    fireEvent.click(run);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "compareJobs",
        "source",
        "older",
        "newer",
        "key",
      ),
    );
  },
);

it("チェックポイント追加時に明示した版を保ち、未選択の欄だけ最新の候補に更新する", async () => {
  const invoke = vi.fn().mockResolvedValue([]);
  vi.stubGlobal("grove", { invoke });
  const view = render(
    <CompareJobs {...comparisonProps} points={[newest, newer, older]} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "2つの版で挙動を比較" }));
  const before = screen.getByRole("combobox", { name: "A" });
  const after = screen.getByRole("combobox", { name: "B" });
  fireEvent.change(before, { target: { value: "older" } });
  const added = point("added", 4);
  view.rerender(
    <CompareJobs {...comparisonProps} points={[added, newest, newer, older]} />,
  );
  expect(before).toHaveProperty("value", "older");
  expect(after).toHaveProperty("value", "added");
  fireEvent.change(after, { target: { value: "newer" } });
  view.rerender(
    <CompareJobs
      {...comparisonProps}
      points={[point("later", 5), added, newest, newer, older]}
    />,
  );
  const run = screen.getByRole("button", { name: "2つの版で実行" });
  await waitFor(() => expect(run.hasAttribute("disabled")).toBe(false));
  expect(before).toHaveProperty("value", "older");
  expect(after).toHaveProperty("value", "newer");
  fireEvent.click(run);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "compareJobs",
      "source",
      "older",
      "newer",
      "key",
    ),
  );
});

it("指定された比較の初回実行だけに PNG パスを渡す", async () => {
  const invoke = vi.fn().mockResolvedValue([]);
  vi.stubGlobal("grove", { invoke });
  render(<CompareJobs {...comparisonProps} points={[newer, older]} />);
  fireEvent.click(screen.getByRole("button", { name: "2つの版で挙動を比較" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "PNG の出力パス（任意）" }),
    {
      target: { value: "test-output/checkout.png" },
    },
  );
  const run = screen.getByRole("button", { name: "2つの版で実行" });
  await waitFor(() => expect(run.hasAttribute("disabled")).toBe(false));
  fireEvent.click(run);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "compareJobs",
      "source",
      "older",
      "newer",
      "key",
      "test-output/checkout.png",
    ),
  );
});

function screenshotRows() {
  return ([older, newer] as const).map(({ rev }, side) => ({
    child: `child-${side}`,
    batch: "pair",
    created: 3,
    target: rev,
    name: `test ${side}`,
    command: "make test",
    output: "",
    side,
    state: "completed",
    screenshotPath: "test-output/checkout.png",
    screenshotStatus: "saved",
  }));
}

it("画像の読み込みと削除の失敗から回復し、削除後は同じ比較にフォーカスを戻す", async () => {
  const left = "data:image/png;base64,QQ==";
  const right = "data:image/png;base64,Qg==";
  let reads = 0;
  let removals = 0;
  let removed = false;
  const pendingRemoval = deferred<void>();
  const invoke = vi.fn(async (operation: string) => {
    if (operation === "jobComparisons") {
      return screenshotRows().map((row) => ({
        ...row,
        screenshotStatus: removed ? "removed" : "saved",
      }));
    }
    if (operation === "jobComparisonScreenshots") {
      if (++reads === 1) throw new Error("database temporarily unavailable");
      return [
        { status: "saved", side: 1, url: right, width: 120, height: 60 },
        { status: "saved", side: 0, url: left, width: 100, height: 50 },
      ];
    }
    if (operation === "removeJobComparisonScreenshots") {
      if (++removals === 1) throw new Error("write failed");
      await pendingRemoval.promise;
      removed = true;
      return;
    }
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  render(<CompareJobs {...comparisonProps} points={[newer, older]} />);
  fireEvent.click(screen.getByRole("button", { name: "2つの版で挙動を比較" }));
  const screenshots = await screen.findByRole("region", {
    name: "タスクのスクリーンショット",
  });
  expect((await within(screenshots).findByRole("alert")).textContent).toContain(
    "保存画像を読み込めません。",
  );
  fireEvent.click(
    within(screenshots).getByRole("button", { name: "再読み込み" }),
  );
  const imageA = await within(screenshots).findByRole("img", {
    name: "A のタスク出力画像",
  });
  const imageB = within(screenshots).getByRole("img", {
    name: "B のタスク出力画像",
  });
  expect(imageA.getAttribute("src")).toBe(left);
  expect(imageB.getAttribute("src")).toBe(right);
  expect(within(screenshots).getByText("100 × 50 px")).toBeTruthy();
  expect(within(screenshots).getByText("120 × 60 px")).toBeTruthy();
  fireEvent.error(imageB);
  expect(
    within(screenshots).getByText("有効な静止 PNG として開けません。"),
  ).toBeTruthy();
  expect(
    within(screenshots).getByRole("img", { name: "A のタスク出力画像" }),
  ).toBe(imageA);
  const remove = within(screenshots).getByRole("button", {
    name: "保存画像を履歴から削除",
  });
  fireEvent.click(remove);
  expect((await within(screenshots).findByRole("alert")).textContent).toContain(
    "保存画像を削除できません。",
  );
  expect(
    within(screenshots).getByRole("img", { name: "A のタスク出力画像" }),
  ).toBe(imageA);
  remove.focus();
  fireEvent.click(remove);
  expect(remove).toHaveProperty("disabled", true);
  await act(async () => pendingRemoval.resolve());
  expect(within(screenshots).queryByRole("img")).toBeNull();
  expect(
    within(screenshots).getAllByText("保存画像を履歴から削除しました。"),
  ).toHaveLength(2);
  expect(document.activeElement).toBe(screenshots);
  expect(invoke.mock.calls).toEqual([
    ["jobComparisons", "source"],
    ["jobComparisonScreenshots", "source", "pair"],
    ["jobComparisonScreenshots", "source", "pair"],
    ["removeJobComparisonScreenshots", "source", "pair"],
    ["removeJobComparisonScreenshots", "source", "pair"],
    ["jobComparisons", "source"],
  ]);
});

it.each([
  [
    "requested",
    "interrupted",
    "タスクを中断したため、画像を保存していません。",
  ],
  ["requested", "failed", "タスクが失敗したため、画像を保存していません。"],
  ["requested", "completed", "開始版と画像の対応を確認できません。"],
  ["exists", "failed", "開始前から PNG があるため、起動を中止しました。"],
  ["unsafe", "failed", "出力先のリンクやアクセス状態を確認してください。"],
  ["missing", "completed", "指定した PNG が出力されませんでした。"],
  [
    "changed",
    "completed",
    "出力または作業先が変わり、画像を取得できませんでした。",
  ],
  [
    "tooLarge",
    "completed",
    "PNG が 2 MiB、1200 万画素、または1辺8192 pxの上限を超えています。",
  ],
  ["expired", "completed", "保存上限を超えたため画像を削除しました。"],
] as const)(
  "比較 %s / %s の画像が表示できない理由を履歴で読める",
  async (status, state, message) => {
    const rows = screenshotRows().map((row) => ({
      ...row,
      state,
      screenshotStatus: status,
    }));
    const invoke = vi.fn().mockResolvedValue(rows);
    vi.stubGlobal("grove", { invoke });
    render(<CompareJobs {...comparisonProps} points={[newer, older]} />);
    fireEvent.click(
      screen.getByRole("button", { name: "2つの版で挙動を比較" }),
    );
    const screenshots = await screen.findByRole("region", {
      name: "タスクのスクリーンショット",
    });
    expect(within(screenshots).getAllByText(message)).toHaveLength(2);
    expect(within(screenshots).queryByRole("img")).toBeNull();
    expect(
      within(screenshots).queryByRole("button", {
        name: "保存画像を履歴から削除",
      }),
    ).toBeNull();
    expect(invoke).toHaveBeenCalledExactlyOnceWith("jobComparisons", "source");
  },
);

it("もう片方のタスクが実行中なら画像の読み込みと次の比較を待つ", async () => {
  const [left, right] = screenshotRows();
  const invoke = vi
    .fn()
    .mockResolvedValue([
      left,
      { ...right, state: "running", screenshotStatus: "requested" },
    ]);
  vi.stubGlobal("grove", { invoke });
  render(<CompareJobs {...comparisonProps} points={[newer, older]} />);
  fireEvent.click(screen.getByRole("button", { name: "2つの版で挙動を比較" }));
  expect(
    await screen.findByText("もう一方のタスクの終了を待っています。"),
  ).toBeTruthy();
  expect(screen.getByText("タスクの終了を待っています。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "2つの版で実行" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith("jobComparisons", "source");
});

it("比較結果を読めない間は起動せず、開始確認に失敗した後も履歴を照合する", async () => {
  let reads = 0;
  const invocation = deferred<Error>();
  const invoke = vi.fn(async (key: string) => {
    if (key === "jobComparisons") {
      if (++reads === 1) throw new Error("Could not read comparisons");
      return [];
    }
    if (key === "compareJobs") throw await invocation.promise;
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  const { rerender } = render(
    <CompareJobs
      {...comparisonProps}
      selected={undefined}
      points={[newer, older]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "2つの版で挙動を比較" }));
  expect(
    screen.getByText("一覧から比較するタスクを選んでください。"),
  ).toBeTruthy();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("比較結果を取得できません。");
  rerender(<CompareJobs {...comparisonProps} points={[newer, older]} />);
  const run = screen.getByRole("button", { name: "2つの版で実行" });
  expect(run).toHaveProperty("disabled", true);
  fireEvent.click(within(alert).getByRole("button", { name: "再読み込み" }));
  await waitFor(() => expect(run).toHaveProperty("disabled", false));
  const before = screen.getByRole("combobox", { name: "A" });
  fireEvent.change(before, { target: { value: "newer" } });
  expect(run).toHaveProperty("disabled", true);
  fireEvent.click(run);
  expect(invoke.mock.calls.filter(([key]) => key === "compareJobs")).toEqual(
    [],
  );

  fireEvent.change(before, { target: { value: "older" } });
  fireEvent.click(run);
  expect(run.textContent).toBe("比較を準備中…");
  expect(before).toHaveProperty("disabled", true);
  await act(async () =>
    invocation.resolve(new Error("比較の開始応答が失われました")),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "作成済みのセッションと実行状況を確認してください。",
  );
  expect(invoke.mock.calls).toEqual([
    ["jobComparisons", "source"],
    ["jobComparisons", "source"],
    ["compareJobs", "source", "older", "newer", "key"],
    ["jobComparisons", "source"],
  ]);
});
