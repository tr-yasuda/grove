import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { it, expect, vi } from "vitest";
import { gh } from "./client.ts";
import { requireMergeApproval } from "./pulls.ts";
import { withMerge } from "./policy.ts";
import { GitHubWritePreflightError } from "./preflight.ts";
vi.mock("./client.ts", () => ({ gh: vi.fn() }));
const repo = "org/project";
const action = {
  kind: "merge",
  number: 17,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  headRef: "topic",
  baseRef: "main",
  method: "squash",
} as const;
const pr = {
  number: 17,
  state: "OPEN",
  isDraft: false,
  isCrossRepository: false,
  headRefName: "topic",
  baseRefName: "main",
  headRefOid: action.headSha,
  baseRefOid: action.baseSha,
  mergeable: "MERGEABLE",
  reviewDecision: "APPROVED",
};
function respond(
  change: object = {},
  count = 1,
  status = "SUCCESS",
  limit = count,
) {
  const contexts = {
    totalCount: count,
    nodes: Array.from({ length: limit }, () => ({ state: status })),
  };
  const commits = {
    nodes: [
      { commit: { oid: action.headSha, statusCheckRollup: { contexts } } },
    ],
  };
  vi.mocked(gh).mockResolvedValueOnce(
    JSON.stringify({
      data: {
        repository: {
          nameWithOwner: repo,
          pullRequest: { ...pr, commits, ...change },
        },
      },
    }),
  );
}
it.each([
  { number: 18 },
  { isDraft: true },
  { isCrossRepository: true },
  { state: "CLOSED" },
  { headRefName: "other" },
  { headRefOid: action.baseSha },
  { baseRefOid: action.headSha },
  { baseRefName: "other" },
  { mergeable: "UNKNOWN" },
  { reviewDecision: null },
  { reviewDecision: "CHANGES_REQUESTED" },
  { commits: { nodes: [] } },
])("マージ条件を満たさない PR を拒否する %j", async (change) => {
  respond(change);
  await expect(requireMergeApproval(repo, action)).rejects.toBeInstanceOf(
    GitHubWritePreflightError,
  );
});
it.each([
  [0, 0, false],
  [1, 1, true],
  [99, 99, true],
  [100, 100, false],
  [101, 100, false],
  [2, 1, false],
] as const)(
  "全検査 %i 件、取得 %i 件でマージ可否を判定する",
  async (count, limit, allowed) => {
    respond({}, count, "SUCCESS", limit);
    const result = await requireMergeApproval(repo, action).then(
      () => true,
      (error: unknown) => {
        if (error instanceof GitHubWritePreflightError) return false;
        throw error;
      },
    );
    expect(result).toBe(allowed);
  },
);
it.each(["PENDING", "FAILURE", "ERROR"])(
  "検査が %s なら拒否する",
  async (state) => {
    respond({}, 1, state);
    await expect(requireMergeApproval(repo, action)).rejects.toBeInstanceOf(
      GitHubWritePreflightError,
    );
  },
);
it("別セッションから同じ PR に同時にマージを要求できず、終了後は再確認できる", async () => {
  const target = { repository: repo, ...action };
  const send = vi.fn(async () => true);
  await withMerge(target, async () => {
    await expect(
      withMerge({ ...target, repository: repo.toUpperCase() }, send),
    ).rejects.toThrow(errorWithMessage("処理中"));
    expect(send).not.toHaveBeenCalled();
  });
  await withMerge(target, send);
  expect(send).toHaveBeenCalledTimes(1);
});
