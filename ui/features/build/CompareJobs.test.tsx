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
