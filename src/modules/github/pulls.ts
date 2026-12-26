import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { gitText } from "../git/cli.ts";
import { assertOwner } from "../git/worktrees.ts";
import type { Store } from "../../store.ts";
import { canMerge, completeChecks, mergeMethod, withMerge } from "./policy.ts";

const name = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const id = z.string().regex(/^[a-f0-9]{40}$/);
const branch = z
  .string()
  .min(1)
  .max(255)
  // Literal branch names only. Never expand Git's previous-checkout syntax.
  .refine(
    (value) =>
      value !== "HEAD" &&
      !value.startsWith("-") &&
      !value.endsWith(".") &&
      !value.includes("..") &&
      !value.includes("@{") &&
      !/[~^:?*[\\\p{Cs}]/u.test(value) &&
      [...value].every(
        (char) => char.charCodeAt(0) > 32 && char.charCodeAt(0) !== 127,
      ) &&
      value
        .split("/")
        .every(
          (part) =>
            part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"),
        ),
  );
const binding = z.object({ repository: name, head: id, branch });
export const pullRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read") }),
  binding.extend({
    kind: z.literal("create"),
    title: z.string().trim().min(1).max(256),
    body: z.string().max(32000),
    base: branch,
  }),
  binding.extend({
    kind: z.literal("merge"),
    method: mergeMethod,
    number: z.int().positive(),
    base: id,
    baseName: branch,
  }),
]);
const result = z.object({
  number: z.int().positive(),
  title: z.string(),
  url: z.url(),
  headRefOid: id,
  baseRefName: branch,
  headRefName: branch,
  isCrossRepository: z.boolean(),
  isDraft: z.boolean(),
  mergeable: z.string(),
  reviewDecision: z.string().nullish(),
  statusCheckRollup: z
    .array(
      z.object({
        name: z.string().optional(),
        context: z.string().optional(),
        conclusion: z.string().nullish(),
        state: z.string().nullish(),
        status: z.string().nullish(),
      }),
    )
    .nullish(),
  reviews: z.array(
    z.object({
      author: z.object({ login: z.string() }).nullable(),
      state: z.string(),
      body: z.string(),
    }),
  ),
});
// gh 2.46 exposes headRefOid but not baseRefOid in "pr list --json".
const pullRef = z.object({
  ref: branch,
  sha: id,
  repo: z.object({ full_name: name }),
});
const pullDetail = z.object({
  number: z.int().positive(),
  state: z.string(),
  draft: z.boolean(),
  mergeable: z.boolean().nullable(),
  head: pullRef,
  base: pullRef,
});
const exec = promisify(execFile);
const fields = Object.keys(result.shape).join(",");
export function originName(url: string) {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
      url,
    );
  if (!match || match[1].split("/").some((part) => /^\.+$/.test(part)))
    throw Error("github.com の origin が必要です。");
  return name.parse(match[1]);
}
export function ready(pr: z.infer<typeof result>, head: string) {
  const checks = pr.statusCheckRollup ?? [];
  return canMerge(
    pr.headRefOid === head,
    !pr.isDraft && pr.mergeable === "MERGEABLE",
    pr.reviewDecision === "APPROVED",
    completeChecks(checks.length) &&
      checks.every((c) => (c.conclusion || c.state) === "SUCCESS"),
  );
}
export async function githubPull(
  store: Store,
  sessionId: string,
  request: z.infer<typeof pullRequest>,
) {
  if (request.kind === "merge")
    return withMerge(request, (method) =>
      performPull(store, sessionId, { ...request, method }),
    );
  return performPull(store, sessionId, request);
}

async function performPull(
  store: Store,
  sessionId: string,
  request: z.infer<typeof pullRequest>,
) {
  const session = store.get(sessionId);
  const { cwd, repo } = session;
  await assertOwner(cwd, repo, sessionId.slice(0, 8));
  const repository = originName(
    await gitText(cwd, ["remote", "get-url", "origin"]),
  );
  const current = branch.parse(
    await gitText(cwd, ["branch", "--show-current"]),
  );
  const head = id.parse(await gitText(cwd, ["rev-parse", "HEAD"]));
  const context = { repository, head, branch: current };
  if (
    request.kind !== "read" &&
    (session.archived ||
      request.repository !== repository ||
      request.head !== head ||
      request.branch !== current)
  )
    throw Error("作業先が変わりました。再取得してください。");
  async function confirmWorkspace() {
    await assertOwner(cwd, repo, sessionId.slice(0, 8));
    const [remote, local, tip] = await Promise.all([
      gitText(cwd, ["remote", "get-url", "origin"]),
      gitText(cwd, ["branch", "--show-current"]),
      gitText(cwd, ["rev-parse", "HEAD"]),
    ]);
    const now = store.get(sessionId);
    if (
      now.archived ||
      now.cwd !== cwd ||
      now.repo !== repo ||
      originName(remote) !== repository ||
      local !== current ||
      tip !== head
    )
      throw Error("作業先が変わりました。再取得してください。");
  }
  async function gh(args: string[]) {
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^GIT_|^GH_REPO$/.test(key),
        ),
      );
      const { stdout } = await exec("gh", args, {
        cwd,
        env: {
          ...env,
          GH_HOST: "github.com",
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
        },
        timeout: 30000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return stdout.trim();
    } catch {
      throw Error(
        "GitHub CLI の処理を確認できません。認証・通信と GitHub 上の結果を確認してください。",
      );
    }
  }
  const scope = ["--repo", "github.com/" + repository];
  const read = async () => {
    const prs = z
      .array(result)
      .parse(
        JSON.parse(
          await gh([
            "pr",
            "list",
            ...scope,
            "--head",
            current,
            "--state",
            "open",
            "--limit",
            "2",
            "--json",
            fields,
          ]),
        ),
      );
    if (prs.some((pr) => pr.isCrossRepository || pr.headRefName !== current))
      throw Error("フォークの PR は GitHub で確認してください。");
    if (prs.length > 1)
      throw Error(
        "このブランチに複数の PR があります。GitHub で確認してください。",
      );
    return prs[0] ?? null;
  };
  const changed = () =>
    Error("PR、承認または CI が変わりました。再取得してください。");
  async function withBase(pr: z.infer<typeof result>) {
    const response = await gh([
      "api",
      "repos/" + repository + "/pulls/" + pr.number,
    ]);
    const detail = pullDetail.safeParse(JSON.parse(response)).data;
    if (
      !detail ||
      detail.number !== pr.number ||
      detail.state !== "open" ||
      detail.draft !== pr.isDraft ||
      detail.head.repo.full_name.toLowerCase() !== repository.toLowerCase() ||
      detail.base.repo.full_name.toLowerCase() !== repository.toLowerCase() ||
      detail.head.ref !== pr.headRefName ||
      detail.head.sha !== pr.headRefOid ||
      detail.base.ref !== pr.baseRefName
    )
      throw changed();
    return {
      ...pr,
      baseRefOid: detail.base.sha,
      mergeable:
        detail.mergeable === false
          ? "CONFLICTING"
          : detail.mergeable === null
            ? "UNKNOWN"
            : pr.mergeable,
    };
  }
  if (request.kind === "read") {
    const listed = await read();
    const pr = listed ? await withBase(listed) : null;
    const comments = pr
      ? z
          .array(
            z.object({
              path: z.string(),
              line: z.int().nullable(),
              body: z.string(),
              user: z.object({ login: z.string() }).nullable(),
            }),
          )
          .parse(
            JSON.parse(
              await gh([
                "api",
                "repos/" +
                  repository +
                  "/pulls/" +
                  pr.number +
                  "/comments?per_page=100",
              ]),
            ),
          )
      : [];
    return { ...context, pr, comments, mergeable: !!pr && ready(pr, head) };
  }
  if (request.kind === "create") {
    const remote = z
      .object({ object: z.object({ sha: id }) })
      .parse(
        JSON.parse(
          await gh([
            "api",
            "repos/" +
              repository +
              "/git/ref/heads/" +
              current.split("/").map(encodeURIComponent).join("/"),
          ]),
        ),
      );
    if (remote.object.sha !== head)
      throw Error("先に対象のコミットを origin へ push してください。");
    await confirmWorkspace();
    await gh([
      "pr",
      "create",
      ...scope,
      "--head",
      current,
      "--base",
      request.base,
      "--title",
      request.title,
      "--body",
      request.body,
    ]);
  } else {
    const confirmPull = async () => {
      const pr = await read();
      if (
        !pr ||
        pr.number !== request.number ||
        pr.baseRefName !== request.baseName ||
        !ready(pr, head)
      )
        throw changed();
      return pr;
    };
    const pr = await withBase(await confirmPull());
    if (pr.baseRefOid !== request.base || !ready(pr, head)) throw changed();
    // REST has no review decision or CI rollup. Recheck both after the extra request.
    await confirmPull();
    await confirmWorkspace();
    // Never fall back to gh pr merge: it may enqueue or enable auto-merge.
    const response = await gh([
      "api",
      "--method",
      "PUT",
      "repos/" + repository + "/pulls/" + pr.number + "/merge",
      "-f",
      "sha=" + head,
      "-f",
      "merge_method=" + request.method,
    ]);
    try {
      z.object({ merged: z.literal(true) }).parse(JSON.parse(response));
    } catch {
      throw Error(
        "直接マージの完了を確認できません。GitHub で結果とマージ条件を確認してください。",
      );
    }
  }
  return null;
}
