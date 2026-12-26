import { randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdtemp,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, gitText, nulFields } from "../git/cli.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { revision } from "../git/validation.ts";
import { assertOwner } from "../git/worktrees.ts";
import type { Session } from "../sessions/session.ts";
import { repository as repositorySchema } from "./links.ts";
import { GitHubWritePreflightError } from "./preflight.ts";

export type PullRequestHead = { repo: string; number: number; head: string };

type LocalInfo = {
  head: string;
  branch: string | null;
  tree: string | null;
  staged: boolean;
  stagedFiles: string[];
  repositories: string[];
  pushRepositories: string[];
};

async function checkout(cwd: string) {
  const branch = (await gitText(cwd, ["branch", "--show-current"])) || null;
  const head = revision(await gitText(cwd, ["rev-parse", "--verify", "HEAD"]));
  return { branch, head };
}

async function indexTree(cwd: string, index?: string) {
  return revision(await gitText(cwd, ["write-tree"], index));
}

async function assertOrdinaryCommit(cwd: string) {
  const directory = await gitText(cwd, ["rev-parse", "--absolute-git-dir"]);
  for (const marker of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
  ]) {
    const exists = await lstat(join(directory, marker)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      },
    );
    if (exists) {
      throw new GitHubWritePreflightError(
        "マージなどの操作が進行中です。Git の操作を完了してからコミットしてください。",
      );
    }
  }
}

function repositoryFromUrl(url: string) {
  const match = url.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::22)?\/|ssh:\/\/git@ssh\.github\.com:443\/)([a-z\d-]+\/[a-z\d_.-]+?)(?:\.git)?\/?$/i,
  );
  const parsed = repositorySchema.safeParse(match?.[1]);
  return parsed.success ? parsed.data.toLowerCase() : undefined;
}

async function githubRemotes(cwd: string, direction: "fetch" | "push") {
  const names = (await gitText(cwd, ["remote"])).split("\n").filter(Boolean);
  const entries = new Map<string, string>();
  for (const name of names) {
    const options = direction === "push" ? ["--push"] : [];
    const urls = await gitText(cwd, [
      "remote",
      "get-url",
      ...options,
      "--all",
      "--",
      name,
    ]).catch(() => "");
    const repo = repositoryFromUrl(urls);
    if (repo && !entries.has(repo)) entries.set(repo, urls);
  }
  return entries;
}

export async function localInfo(session: Session): Promise<LocalInfo> {
  const { cwd, repo } = session;
  return withWorktreeLock(cwd, async () => {
    await assertOwner(cwd, repo);
    const current = await checkout(cwd);
    const tree = await indexTree(cwd).catch(() => null);
    const stagedFiles = tree
      ? nulFields(
          await git(cwd, [
            "diff-tree",
            "-r",
            "--no-renames",
            "--name-only",
            "-z",
            current.head,
            tree,
            "--",
          ]),
        )
      : [];
    const fetchRepositories = await githubRemotes(cwd, "fetch");
    const pushRepositories = [...(await githubRemotes(cwd, "push")).keys()];
    const repositories = [
      ...new Set([...fetchRepositories.keys(), ...pushRepositories]),
    ];
    return {
      ...current,
      tree,
      staged: stagedFiles.length > 0,
      stagedFiles,
      repositories,
      pushRepositories,
    };
  });
}

function rejectLocalPreflight(): never {
  throw new GitHubWritePreflightError("セッションの作業先を確認できません。");
}

export async function commit(
  session: Session,
  head: string,
  tree: string,
  message: string,
  branch: string,
): Promise<{ head: string; treeMatches: boolean }> {
  revision(head);
  revision(tree);
  const { cwd, repo } = session;
  return withWorktreeLock(cwd, async () => {
    await assertOwner(cwd, repo).catch(rejectLocalPreflight);
    const temporary = await mkdtemp(join(tmpdir(), "grove-commit-")).catch(
      rejectLocalPreflight,
    );
    const index = join(temporary, "index");
    const messageFile = join(temporary, "message");
    try {
      try {
        const liveIndex = await gitText(cwd, [
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "index",
        ]);
        const { mtime } = await stat(liveIndex);
        await copyFile(liveIndex, index);
        await utimes(index, mtime, mtime);
        await writeFile(messageFile, message, { mode: 0o600 });
        const current = await checkout(cwd).catch(rejectLocalPreflight);
        if (
          current.head !== head ||
          current.branch !== branch ||
          (await indexTree(cwd, index)) !== tree
        ) {
          throw new GitHubWritePreflightError(
            "確認したステージ済み変更またはブランチが変わりました。",
          );
        }
        await assertOwner(cwd, repo).catch(rejectLocalPreflight);
        await assertOrdinaryCommit(cwd);
      } catch (error) {
        if (error instanceof GitHubWritePreflightError) throw error;
        throw new GitHubWritePreflightError(
          "ステージ済み変更を確認できません。Git の index を確認してください。",
        );
      }
      try {
        await git(cwd, ["commit", "-F", messageFile], index);
        const commitRef = `refs/heads/${branch}`;
        const [created, parent, actualTree] = (
          await gitText(cwd, [
            "show",
            "-s",
            "--format=%H%n%P%n%T",
            commitRef,
            "--",
          ])
        ).split("\n");
        if (parent !== head) throw Error("コミットの親が変わりました。");
        return {
          head: revision(created),
          treeMatches: revision(actualTree) === tree,
        };
      } catch {
        throw Error(
          "コミットの完了を確認できません。セッションの履歴と Git の設定を確認してください。",
        );
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
}

async function pushCheckedHead(
  session: Session,
  repository: string,
  head: string,
  branch: string,
  target: { branch: string; expectedHead?: string },
): Promise<void> {
  revision(head);
  const { cwd, repo } = session;
  return withWorktreeLock(cwd, async () => {
    await assertOwner(cwd, repo).catch(rejectLocalPreflight);
    const destination = `refs/heads/${target.branch}`;
    try {
      await git(cwd, ["check-ref-format", destination]);
    } catch {
      throw new GitHubWritePreflightError(
        "送信先のブランチ名を確認してください。",
      );
    }
    const url = (
      await githubRemotes(cwd, "push").catch(rejectLocalPreflight)
    ).get(repository.toLowerCase());
    if (!url)
      throw new GitHubWritePreflightError(
        "確認した GitHub の送信先が見つかりません。",
      );
    // Use the resolved URL in a single rewrite so a later change to a named
    // remote's push URLs, mirror setting or refspec cannot affect this push.
    const alias = `grove-github-${randomUUID()}`;
    const transport = [
      "-c",
      "http.followRedirects=false",
      "-c",
      `url.${url}.insteadOf=${alias}`,
    ];
    const { expectedHead } = target;
    if (expectedHead) {
      await assertFastForward(cwd, expectedHead, head);
      const actual = await gitText(cwd, [
        ...transport,
        "ls-remote",
        "--refs",
        "--",
        alias,
        destination,
      ]).catch(() => {
        throw new GitHubWritePreflightError(
          "GitHub の送信先ブランチを確認できません。",
        );
      });
      if (actual !== `${expectedHead}\t${destination}`) {
        throw new GitHubWritePreflightError(
          "PR の送信先ブランチが変わりました。PR を更新してから再確認してください。",
        );
      }
    }
    await assertOwner(cwd, repo).catch(rejectLocalPreflight);
    const current = await checkout(cwd).catch(rejectLocalPreflight);
    if (current.head !== head || current.branch !== branch) {
      throw new GitHubWritePreflightError(
        "確認した HEAD またはブランチが変わりました。送信するコミットを確認してください。",
      );
    }
    // The ancestry check uses immutable object IDs. The lease makes that
    // fast-forward proof apply to the advertised and updated ref atomically.
    const lease = expectedHead
      ? [`--force-with-lease=${destination}:${expectedHead}`]
      : [];
    let response: string;
    try {
      response = await gitText(cwd, [
        ...transport,
        "push",
        "--porcelain",
        "--no-follow-tags",
        "--recurse-submodules=no",
        ...lease,
        "--",
        alias,
        `${head}:${destination}`,
      ]);
    } catch (error) {
      if (
        expectedHead &&
        error instanceof Error &&
        "stdout" in error &&
        Buffer.isBuffer(error.stdout) &&
        error.stdout
          .toString("utf8")
          .split("\n")
          .some(
            (line) =>
              line.startsWith("!\t") &&
              line.endsWith("\t[rejected] (stale info)"),
          )
      ) {
        throw new GitHubWritePreflightError(
          "PR の送信先ブランチが変わりました。PR を更新してから再確認してください。",
        );
      }
      throw Error(
        "GitHub への push の完了を確認できません。送信先のブランチ、認証、更新状況を確認してください。",
      );
    }
    if (
      expectedHead &&
      expectedHead !== head &&
      response.split("\n").some((line) => line.startsWith("=\t"))
    ) {
      throw new GitHubWritePreflightError(
        "PR の送信先ブランチが変わりました。PR を更新してから再確認してください。",
      );
    }
  });
}

async function assertFastForward(
  cwd: string,
  expectedHead: string,
  head: string,
) {
  try {
    const graftsPath = await gitText(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "info/grafts",
    ]);
    const grafts = await lstat(graftsPath).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      },
    );
    if (grafts) throw Error("Git grafts are active");
    await git(cwd, [
      "--no-replace-objects",
      "-c",
      "core.commitGraph=false",
      "merge-base",
      "--is-ancestor",
      expectedHead,
      head,
    ]);
  } catch {
    throw new GitHubWritePreflightError(
      "PR の先端を含む履歴をセッションで確認できません。変更を取り込んでから再確認してください。",
    );
  }
}

export function push(
  session: Session,
  repository: string,
  head: string,
  branch: string,
) {
  return pushCheckedHead(session, repository, head, branch, { branch });
}

export function pushToPull(
  session: Session,
  repository: string,
  head: string,
  branch: string,
  destination: string,
  expectedHead: string,
): Promise<void> {
  return pushCheckedHead(session, repository, head, branch, {
    branch: destination,
    expectedHead: revision(expectedHead),
  });
}

export async function withPullRequestHead<T>(
  cwd: string,
  source: PullRequestHead,
  createAtHead: (head: string) => Promise<T>,
) {
  const head = revision(source.head);
  if (
    !repositorySchema.safeParse(source.repo).success ||
    !Number.isSafeInteger(source.number) ||
    source.number < 1
  ) {
    throw Error("GitHub のリポジトリ名と PR 番号を確認してください。");
  }
  const remotes = await githubRemotes(cwd, "fetch");
  const url =
    remotes.get(source.repo.toLowerCase()) ??
    `https://github.com/${source.repo}.git`;
  const sourceRef = `refs/pull/${source.number}/head`;
  const temporaryRef = `refs/ade/github-fetch/${randomUUID()}`;
  let fetched: string | undefined;
  try {
    try {
      await git(cwd, [
        "-c",
        "fetch.writeCommitGraph=false",
        "fetch",
        "--no-write-fetch-head",
        "--no-tags",
        "--no-prune",
        "--no-prune-tags",
        "--no-auto-maintenance",
        "--no-recurse-submodules",
        "--refmap=",
        "--",
        url,
        `${sourceRef}:${temporaryRef}`,
      ]);
    } catch {
      throw Error(
        "GitHub から PR を取得できません。PR と Git の認証を確認してください。",
      );
    } finally {
      const reference = await gitText(cwd, [
        "show-ref",
        "--verify",
        "--hash",
        temporaryRef,
      ]).catch(() => undefined);
      if (reference) fetched = revision(reference);
    }
    if (fetched !== head) {
      throw Error(
        "PR の版が変わりました。PR を更新してから作業を開始してください。",
      );
    }
    if (
      await gitText(cwd, [
        "for-each-ref",
        "--count=1",
        "--format=%(refname)",
        "refs/replace/",
      ])
    ) {
      throw Error(
        "refs/replace により PR の内容が置き換わる可能性があります。置換のないリポジトリで開始してください。",
      );
    }
    return await createAtHead(head);
  } finally {
    if (fetched) await git(cwd, ["update-ref", "-d", temporaryRef, fetched]);
  }
}
