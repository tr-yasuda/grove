import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { pullRequest } from "./pulls.ts";

it("作成・マージ元・マージ先で Git と同じ Unicode ブランチ名を受け付ける", () => {
  const bindings = {
    repository: "org/repo",
    branch: "feature/日本語",
    head: "a".repeat(40),
  };
  const create = {
    ...bindings,
    kind: "create",
    title: "修正",
    body: "",
    base: "統合/最新",
  };
  const merge = {
    ...bindings,
    kind: "merge",
    method: "merge",
    number: 1,
    base: "b".repeat(40),
    baseName: "統合/最新",
  };
  for (const branch of [
    "feature/日本語",
    "한글/작업",
    "fix/⚙️-#13",
    "feature/案+1",
    "release/2026.12",
    "HEAD",
    "--help",
    "a//b",
    "a/",
    "/a",
    "a/.hidden",
    "a.lock/b",
    "a..b",
    "a.",
    "a@{b",
    "a b",
    "a\nb",
    "a:b",
    "a~b",
    "a^b",
    "a?b",
    "a*b",
    "a[b",
    "a\\b",
  ]) {
    const expected =
      spawnSync("git", ["check-ref-format", "--branch", branch]).status === 0;
    expect(pullRequest.safeParse({ ...create, branch }).success, branch).toBe(
      expected,
    );
    expect(
      pullRequest.safeParse({ ...create, base: branch }).success,
      branch,
    ).toBe(expected);
    expect(
      pullRequest.safeParse({ ...merge, baseName: branch }).success,
      branch,
    ).toBe(expected);
  }
  for (const branch of ["a\0b", "@{-1}", "a\ud800"])
    expect(pullRequest.safeParse({ ...create, branch }).success).toBe(false);
});
