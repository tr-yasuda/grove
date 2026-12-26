import { z } from "zod";
import { gh } from "./client.ts";
import { GitHubWritePreflightError } from "./preflight.ts";
import type { SessionRegistration } from "../provisioning/registration.ts";
import type { Session } from "../sessions/session.ts";
import type { Store } from "../../store.ts";
import * as local from "./local.ts";
import * as read from "./read.ts";
import * as remote from "./write.ts";
import type { GitHubAction } from "./actions.ts";
import type { GitHubDelivery } from "./delivery.ts";
import { sessionLink, setLink, pullSummary, type GitHubLink } from "./links.ts";

async function githubViewer() {
  try {
    return z
      .object({ id: z.int().positive(), login: z.string().min(1) })
      .parse(JSON.parse(await gh("user", "GET")));
  } catch {
    throw new GitHubWritePreflightError(
      "GitHub のアカウントを確認できません。gh の認証を確認してください。",
    );
  }
}

function actionTarget(action: GitHubAction) {
  switch (action.kind) {
    case "commit":
      return `${action.branch} · HEAD ${action.head} · tree ${action.tree}`;
    case "push":
      return `${action.branch} · ${action.head}`;
    case "pushToPull":
      return `#${action.number} → ${action.headRepo} / ${action.headRef} · ${action.headSha} → ${action.head}`;
    case "rerun":
      return `run ${action.runId} · attempt ${action.attempt} · ${action.headSha}`;
    case "createDraft":
      return `${action.head} (${action.headSha}) → ${action.base} (${action.baseSha})`;
    case "reply":
      return `#${action.number} · discussion_r${action.commentId} · ${action.headSha}`;
    case "resolve":
      return `#${action.number} · thread ${action.threadId} · ${action.headSha}`;
    default:
      return `#${action.number} · ${action.headSha}`;
  }
}

export function githubApi(
  store: Store,
  registration: SessionRegistration,
  delivery: GitHubDelivery,
  notify: (id: string) => void,
  blocked: (id: string) => boolean,
) {
  const latestRefresh = new Map<string, symbol>();

  function requireAvailableSession(id: string) {
    const session = store.get(id);
    if (blocked(id) || session.archived)
      throw Error("実行中またはアーカイブ済みのセッションでは操作できません。");
    return session;
  }

  async function pushLinkedPull(
    session: Session,
    repo: string,
    action: Extract<GitHubAction, { kind: "pushToPull" }>,
  ) {
    const pull = await read.pull(repo, action.number).catch(() => {
      throw new GitHubWritePreflightError("PR の送信先を再確認できません。");
    });
    const linked = sessionLink(store.db, session.id);
    if (
      linked?.repo !== repo ||
      linked.number !== action.number ||
      pull.state !== "open" ||
      pull.headRepo?.toLowerCase() !== action.headRepo.toLowerCase() ||
      pull.headRef !== action.headRef ||
      pull.headSha !== action.headSha
    )
      throw new GitHubWritePreflightError(
        "PR の送信先または版が変わりました。",
      );
    await local.pushToPull(
      session,
      action.headRepo,
      action.head,
      action.branch,
      action.headRef,
      action.headSha,
    );
    return `${action.headRepo} · ${action.headRef} · ${action.head}`;
  }

  async function executeAction(
    session: Session,
    repo: string,
    action: GitHubAction,
    viewer?: number,
  ) {
    if (action.kind === "commit") {
      const result = await local.commit(
        session,
        action.head,
        action.tree,
        action.message,
        action.branch,
      );
      return result.treeMatches
        ? result.head
        : `コミット作成済み (${result.head})。確認時と内容が異なります。push 前に差分を確認してください。`;
    }
    if (action.kind === "push") {
      await local.push(session, repo, action.head, action.branch);
      return `${repo} · ${action.branch} · ${action.head}`;
    }

    const info = await local.localInfo(session).catch(() => {
      throw new GitHubWritePreflightError(
        "セッションの作業先を確認できません。",
      );
    });
    if (!info.repositories.includes(repo.toLowerCase()))
      throw new GitHubWritePreflightError(
        "GitHub の remote が変わりました。再読み込みしてください。",
      );
    if (
      action.kind === "createDraft" &&
      (info.head !== action.headSha ||
        info.branch !== action.head ||
        !info.pushRepositories.includes(repo.toLowerCase()))
    )
      throw new GitHubWritePreflightError(
        "作業ブランチまたは送信先が変わりました。",
      );
    if (blocked(session.id) || store.get(session.id).archived)
      throw new GitHubWritePreflightError("セッションの状態が変わりました。");

    if (action.kind === "pushToPull")
      return pushLinkedPull(session, repo, action);

    async function checkAccount() {
      if (!viewer || (await githubViewer()).id !== viewer)
        throw new GitHubWritePreflightError(
          "GitHub のアカウントが変わりました。もう一度確認してください。",
        );
    }
    await checkAccount();
    return remote.write(
      async (...args) => {
        await checkAccount();
        return gh(...args);
      },
      repo,
      action,
    );
  }

  return {
    githubViewer,
    githubLink(id: string, link: GitHubLink | null) {
      latestRefresh.delete(id);
      setLink(store.db, id, link);
      notify(id);
    },
    async githubLocal(id: string) {
      const session = store.get(id);
      let info;
      try {
        info = await local.localInfo(session);
      } catch (error) {
        const uncertain = delivery.uncertain(id);
        if (!uncertain) throw error;
        return {
          id,
          uncertain,
          worktreeError: "セッションの作業先を確認できません。",
        };
      }
      return {
        ...info,
        id,
        link: sessionLink(store.db, id),
        uncertain: delivery.uncertain(id),
      };
    },
    githubOverview: (repo: string) => read.overview(repo),
    async githubPull(repo: string, number: number, id?: string) {
      const request = Symbol();
      if (id) latestRefresh.set(id, request);
      try {
        const pull = await read.pull(repo, number);
        const summary = pullSummary(repo, pull);
        if (id && latestRefresh.get(id) === request) {
          const linked = sessionLink(store.db, id);
          if (
            linked?.repo === repo &&
            linked.number === number &&
            (linked.ci !== summary.ci ||
              linked.unresolved !== summary.unresolved)
          ) {
            setLink(store.db, id, summary);
            notify(id);
          }
        }
        return { ...pull, summary };
      } finally {
        if (id && latestRefresh.get(id) === request) latestRefresh.delete(id);
      }
    },
    githubIssue: (repo: string, number: number) => read.issue(repo, number),
    githubLogs: (repo: string, runId: number, attempt: number) =>
      read.logs(repo, runId, attempt),
    githubBranch: (repo: string, branch: string) =>
      remote.branchSha(repo, branch),
    async githubCreate(
      id: string,
      repo: string,
      kind: "pull" | "issue",
      number: number,
      headSha?: string,
    ) {
      const pull = kind === "pull" ? await read.pull(repo, number) : undefined;
      const { title } = pull ?? (await read.issue(repo, number));
      if (pull && (!headSha || pull.headSha !== headSha))
        throw Error("PR の版が変わりました。更新してください。");
      const { repositories } = await local.localInfo(
        requireAvailableSession(id),
      );
      if (!repositories.includes(repo.toLowerCase()))
        throw Error(
          "GitHub の remote が変わりました。再読み込みしてください。",
        );
      const origin = requireAvailableSession(id);
      const source = pull ? { repo, number, head: pull.headSha } : undefined;
      const session = await registration.create(
        origin.repo,
        `${repo} #${number} · ${title}`,
        origin.provider,
        source,
      );
      try {
        if (pull) setLink(store.db, session.id, pullSummary(repo, pull));
      } catch {
        throw Error(
          "セッションは作成済みです。一覧から開いて PR を関連付けてください。",
        );
      } finally {
        notify(session.id);
      }
      return session;
    },
    githubAcknowledge(id: string, receipt: string) {
      delivery.acknowledge(id, receipt);
      notify(id);
    },
    async githubExecute(
      id: string,
      repo: string,
      action: GitHubAction,
      viewer?: number,
    ) {
      const session = requireAvailableSession(id);
      const label = `${repo} ${actionTarget(action)} · ${action.kind}`;
      try {
        return await delivery.execute(id, label, () =>
          executeAction(session, repo, action, viewer),
        );
      } finally {
        notify(id);
      }
    },
  };
}
