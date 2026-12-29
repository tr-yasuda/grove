import { expect, test } from "vitest";
import type { KarmaTest } from "./karmaReport.ts";
import { KarmaResults } from "./karmaResults.ts";

const detail: KarmaTest[] = [
  { name: "rejects", className: "Invoice", status: "failed", details: [] },
];

test("実行順に直近8件の詳細を保持し、別セッションからは取得できない", () => {
  const reports = new KarmaResults();
  for (let index = 0; index < 8; index++)
    reports.save("worktree-1", `run-${index}`, detail);
  expect(reports.read("worktree-1", "run-0")).toEqual(detail);
  reports.save("worktree-2", "run-8", detail);
  expect(reports.read("worktree-1", "run-0")).toBeUndefined();
  expect(reports.read("worktree-1", "run-1")).toEqual(detail);
  expect(reports.read("worktree-1", "run-8")).toBeUndefined();
  expect(reports.read("worktree-2", "run-8")).toEqual(detail);
  expect(reports.retainedRunIds("worktree-2")).toEqual(["run-8"]);
  expect(reports.retainedRunIds("worktree-1")).not.toContain("run-0");

  reports.forget("worktree-1");
  expect(reports.read("worktree-1", "run-1")).toBeUndefined();
  expect(reports.read("worktree-2", "run-8")).toEqual(detail);

  reports.clear();
  expect(reports.read("worktree-2", "run-8")).toBeUndefined();
});
