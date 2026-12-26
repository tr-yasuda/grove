import { it, expect } from "vitest";
import { repositoryFromUrl } from "./local.ts";
import { writeSchema as pullRequest } from "./write.ts";
it("GitHubのSSH・HTTPSだけを同じリポジトリ名に解決する", () => {
  for (const url of [
    "git@github.com:org/repo.git",
    "https://github.com/org/repo",
    "ssh://git@github.com/org/repo.git",
  ])
    expect(repositoryFromUrl(url)).toBe("org/repo");
  for (const url of [
    "https://github.com.evil/org/repo",
    "https://github.com/../repo",
    "git@github.com:org/repo?x",
  ])
    expect(repositoryFromUrl(url)).toBeUndefined();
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
