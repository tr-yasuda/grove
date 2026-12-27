// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
