import { it, expect } from "vitest";
import { originName, pullRequest } from "./pulls.ts";
it("GitHubのSSH・HTTPSだけを同じリポジトリ名に解決する", () => {
  for (const url of [
    "git@github.com:org/repo.git",
    "https://github.com/org/repo",
    "ssh://git@github.com/org/repo.git",
  ])
    expect(originName(url)).toBe("org/repo");
  for (const url of [
    "https://github.com.evil/org/repo",
    "https://github.com/../repo",
    "git@github.com:org/repo?x",
  ])
    expect(() => originName(url)).toThrow("github.com");
});
it("版を指定しないマージを拒否する", () => {
  expect(
    pullRequest.safeParse({
      kind: "merge",
      method: "merge",
      number: 5,
      repository: "org/repo",
      branch: "feature",
    }).success,
  ).toBe(false);
});

it("PR の版違い・CI 未実行・検査中・承認待ちを拒否する", async () => {
  const { ready } = await import("./pulls.ts");
  const head = "a".repeat(40);
  const pr = {
    number: 1,
    title: "PR",
    url: "https://github.com/org/repo/pull/1",
    headRefOid: head,
    headRefName: "candidate",
    baseRefOid: "b".repeat(40),
    baseRefName: "main",
    isCrossRepository: false,
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    statusCheckRollup: [{ conclusion: "SUCCESS" }],
    reviews: [],
  };
  expect(ready(pr, head)).toBe(true);
  expect(ready(pr, "c".repeat(40))).toBe(false);
  for (const change of [
    { statusCheckRollup: [] },
    { statusCheckRollup: [{ status: "IN_PROGRESS" }] },
    { reviewDecision: null },
    { isDraft: true },
    { mergeable: "UNKNOWN" },
  ])
    expect(ready({ ...pr, ...change }, head)).toBe(false);
});

it.each([
  [99, true],
  [100, false],
  [101, false],
] as const)("CI が %i 件なら一覧上限を考慮する", async (count, allowed) => {
  const { ready } = await import("./pulls.ts");
  const head = "a".repeat(40);
  expect(
    ready(
      {
        number: 17,
        title: "PR",
        url: "https://github.com/org/repo/pull/17",
        headRefOid: head,
        headRefName: "feature",
        baseRefName: "main",
        isCrossRepository: false,
        isDraft: false,
        mergeable: "MERGEABLE",
        reviewDecision: "APPROVED",
        reviews: [],
        statusCheckRollup: Array.from({ length: count }, () => ({
          state: "SUCCESS",
        })),
      },
      head,
    ),
  ).toBe(allowed);
});
