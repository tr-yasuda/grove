import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { writeSchema as pullRequest } from "./write.ts";

it("作成・マージ元・マージ先で Git と同じ Unicode ブランチ名を受け付ける", () => {
  const version = { baseSha: "b".repeat(40), headSha: "a".repeat(40) };
  const create = {
    ...version,
    kind: "createPull",
    draft: false,
    title: "修正",
    body: "",
    head: "feature/日本語",
    base: "統合/最新",
  };
  const merge = {
    ...version,
    kind: "merge",
    method: "merge",
    number: 1,
    headRef: "feature/日本語",
    baseRef: "統合/最新",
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
    expect(
      pullRequest.safeParse({ ...create, head: branch }).success,
      branch,
    ).toBe(expected);
    expect(
      pullRequest.safeParse({ ...create, base: branch }).success,
      branch,
    ).toBe(expected);
    expect(
      pullRequest.safeParse({ ...merge, baseRef: branch }).success,
      branch,
    ).toBe(expected);
  }
  for (const branch of ["a\0b", "@{-1}", "a\ud800"])
    expect(pullRequest.safeParse({ ...create, head: branch }).success).toBe(
      false,
    );
});
