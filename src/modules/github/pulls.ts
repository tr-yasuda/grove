import { z } from "zod";
import { gh } from "./client.ts";
import { canMerge, completeChecks } from "./policy.ts";
import { GitHubWritePreflightError } from "./preflight.ts";
import type { WriteAction } from "./write.ts";

const mergeQuery = `query GroveMerge($owner:String!,$name:String!,$number:Int!){
 repository(owner:$owner,name:$name){
  nameWithOwner
  pullRequest(number:$number){
   number state isDraft isCrossRepository baseRefName baseRefOid headRefName headRefOid mergeable reviewDecision
   commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){
    totalCount nodes{... on CheckRun {status conclusion} ... on StatusContext {state}}
   }}}}}
  }
 }
}`;

const checkSchema = z.union([
  z.object({ status: z.string(), conclusion: z.string().nullable() }),
  z.object({ state: z.string() }),
]);
const mergeResponse = z.object({
  data: z.object({
    repository: z.object({
      nameWithOwner: z.string(),
      pullRequest: z.object({
        number: z.int(),
        state: z.string(),
        isDraft: z.boolean(),
        isCrossRepository: z.boolean(),
        baseRefName: z.string(),
        baseRefOid: z.string(),
        headRefName: z.string(),
        headRefOid: z.string(),
        mergeable: z.string(),
        reviewDecision: z.string().nullable(),
        commits: z.object({
          nodes: z
            .array(
              z.object({
                commit: z.object({
                  oid: z.string(),
                  statusCheckRollup: z.object({
                    contexts: z.object({
                      totalCount: z.int(),
                      nodes: z.array(checkSchema).max(100),
                    }),
                  }),
                }),
              }),
            )
            .length(1),
        }),
      }),
    }),
  }),
});

export async function requireMergeApproval(
  repo: string,
  action: Extract<WriteAction, { kind: "merge" }>,
) {
  const [owner, name] = repo.split("/");
  try {
    const raw = await gh("graphql", "POST", {
      query: mergeQuery,
      variables: { owner, name, number: action.number },
    });
    const { repository } = mergeResponse.parse(JSON.parse(raw)).data;
    const pr = repository.pullRequest;
    const { commit } = pr.commits.nodes[0];
    const { totalCount, nodes } = commit.statusCheckRollup.contexts;
    const current =
      repository.nameWithOwner.toLowerCase() === repo.toLowerCase() &&
      pr.number === action.number &&
      pr.state === "OPEN" &&
      !pr.isCrossRepository &&
      pr.headRefName === action.headRef &&
      pr.baseRefName === action.baseRef &&
      pr.baseRefOid === action.baseSha &&
      pr.headRefOid === action.headSha &&
      commit.oid === action.headSha;
    const passed =
      completeChecks(totalCount) &&
      nodes.length === totalCount &&
      nodes.every((check) =>
        "state" in check
          ? check.state === "SUCCESS"
          : check.status === "COMPLETED" && check.conclusion === "SUCCESS",
      );
    if (
      canMerge(
        current,
        !pr.isDraft && pr.mergeable === "MERGEABLE",
        pr.reviewDecision === "APPROVED",
        passed,
      )
    )
      return;
  } catch (cause) {
    throw new GitHubWritePreflightError(
      "承認と CI を確認できません。GitHub で確認してください。",
      { cause },
    );
  }
  throw new GitHubWritePreflightError(
    "対象の版、承認、CI 成功、競合なしを確認できません。GitHub で確認してください。",
  );
}
