import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { readGitLabReview } from "../src/modules/gitlab/review.ts";
import {
  gitLabComment,
  gitLabDiffPath,
  gitLabGraphReplies,
  gitLabGraphSecondPage,
  gitLabEndpoint,
  gitLabFixture,
  gitLabFixtureRepo,
  gitLabMr,
  gitLabNewPath,
  gitLabOldPath,
  gitLabProject,
  gitLabRefs,
  gitLabReply,
} from "./fixtures/gitlabApi.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("実作業ツリーの remote にある MR を開き、現在の行会話を照合して下書きに取り込む", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-gitlab-api-"));
  const { fetch, paths } = gitLabFixture();
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const { repo, git } = gitLabFixtureRepo(scratch);
  const service = new Service(":memory:", () => {});
  try {
    git(
      "remote",
      "set-url",
      "origin",
      `https://grove-fixture@gitlab.com/${gitLabProject}.git`,
    );
    git(
      "remote",
      "add",
      "password-url",
      "https://alternate:fixture-password@gitlab.com/alternate/with-password.git",
    );
    git(
      "remote",
      "add",
      "token-url",
      "https://fixture-token@gitlab.com/alternate/with-token.git",
    );
    const session = await service.create(repo, "設定見直し");
    const handlers = {
      ...service.api,
      flushDraftStorage: vi.fn(),
      reloadRenderer: vi.fn(async () => {}),
      setDialogLanguage: vi.fn(),
      pluginCatalog: vi.fn(async () => ""),
      choose: vi.fn(async () => undefined),
      terminalDrained: vi.fn(),
      input: vi.fn(),
      terminal: vi.fn(async () => {}),
    };
    const before = git("status", "--porcelain");
    expect(
      await dispatchDesktopRequest(handlers, "gitlabProjects", [session.id]),
    ).toEqual([gitLabProject]);
    expect(paths).toEqual([]);
    expect(
      await dispatchDesktopRequest(handlers, "gitlabReview", [
        session.id,
        "other/project",
        7,
      ]),
    ).toEqual({ issue: "remote" });
    expect(paths).toEqual([]);
    const review = await dispatchDesktopRequest(handlers, "gitlabReview", [
      session.id,
      gitLabProject,
      7,
    ]);
    expect(review).toMatchObject({
      url: gitLabMr,
      version: { head: gitLabRefs.head_sha },
      discussions: [
        {
          id: "gid://gitlab/Discussion/aaa",
          status: "current",
          location: {
            oldPath: gitLabOldPath,
            newPath: gitLabNewPath,
            lines: [
              {
                marker: "+",
                newLine: 5,
                text: 'export const defaultLocale = "ja";',
              },
            ],
          },
          notes: [{ body: gitLabComment }, { body: gitLabReply }],
        },
        { id: "gid://gitlab/Discussion/bbb", status: "outdated" },
        { id: "gid://gitlab/Discussion/ccc", status: "current" },
        { id: "gid://gitlab/Discussion/ddd", status: "resolved" },
      ],
    });
    expect(paths).toContain(gitLabGraphSecondPage);
    expect(paths).toContain(gitLabGraphReplies);
    if ("issue" in review) throw Error(review.issue);
    const fingerprint = review.discussions[0].fingerprint;
    const draft = await dispatchDesktopRequest(handlers, "gitlabDraft", [
      session.id,
      gitLabProject,
      7,
      [fingerprint],
      "ja",
    ]);
    expect(draft).toContain(gitLabMr + "#note_24");
    expect(draft).toContain(gitLabComment);
    expect(draft).toContain(gitLabReply);
    expect(draft).toContain(gitLabRefs.start_sha);
    expect(draft).toContain(gitLabOldPath);
    expect(draft).toContain(gitLabNewPath + ":5");
    expect(draft).not.toContain("旧版に対するコメント");
    const unusual = gitLabFixture(
      (_path, data, headers) =>
        new Response(
          JSON.stringify(data).replaceAll(gitLabNewPath, "src/ab\u202ecd.ts"),
          { headers },
        ),
    );
    vi.stubGlobal("fetch", unusual.fetch);
    const reviewWithControl = await service.api.gitlabReview(
      session.id,
      gitLabProject,
      7,
    );
    if ("issue" in reviewWithControl) throw Error(reviewWithControl.issue);
    const selected = reviewWithControl.discussions[0];
    expect(selected.newPath).toContain("\\u202e");
    expect(reviewWithControl.files[0].newPath).toBe(selected.newPath);
    const quotedDraft = await service.api.gitlabDraft(
      session.id,
      gitLabProject,
      7,
      [selected.fingerprint!],
      "ja",
    );
    expect(quotedDraft).not.toContain("\u202e");
    expect(quotedDraft).toContain('変更後 "src/ab\\u202ecd.ts":5');
    const edited = gitLabFixture((path, data, headers) => {
      if (path !== gitLabGraphReplies) return;
      return new Response(
        JSON.stringify(data).replace(gitLabReply, "最新の返信です。"),
        { headers },
      );
    });
    vi.stubGlobal("fetch", edited.fetch);
    expect(
      await dispatchDesktopRequest(handlers, "gitlabDraft", [
        session.id,
        gitLabProject,
        7,
        [fingerprint],
        "ja",
      ]),
    ).toEqual({ issue: "changed" });
    expect(git("status", "--porcelain")).toBe(before);
  } finally {
    service.store.db.close();
    rmSync(scratch, { force: true, recursive: true });
  }
});

it("次ページの取得が空のまま終わった場合は取得済みの指摘も返さない", async () => {
  const { fetch } = gitLabFixture((path) => {
    if (path !== gitLabGraphSecondPage) return;
    return Response.json({
      data: {
        project: {
          mergeRequest: {
            id: "gid://gitlab/MergeRequest/105",
            diffRefs: {
              baseSha: gitLabRefs.base_sha,
              startSha: gitLabRefs.start_sha,
              headSha: gitLabRefs.head_sha,
            },
            discussions: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [],
            },
          },
        },
      },
    });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
    issue: "incomplete",
  });
});

it("GraphQL が返信の読み取りエラーを返した場合は会話をすべて取得できたと扱わない", async () => {
  const { fetch } = gitLabFixture((path, data) => {
    if (path !== gitLabGraphReplies || typeof data !== "object" || !data)
      return;
    return Response.json({ ...data, errors: [{ message: "Unavailable" }] });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
    issue: "incomplete",
  });
});

it("取得時に差分の基点が変わった場合は最新の会話として表示しない", async () => {
  const { fetch } = gitLabFixture((path, data) => {
    if (path !== gitLabEndpoint || typeof data !== "object" || !data) return;
    return Response.json({
      ...data,
      diff_refs: { ...gitLabRefs, start_sha: "e".repeat(40) },
    });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
    issue: "changed",
  });
});

it("変更ファイル数が欠けている場合は取得結果を返さない", async () => {
  const { fetch } = gitLabFixture((path) => {
    if (path !== gitLabDiffPath) return;
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetch);
  await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
    issue: "incomplete",
  });
});

it("現在版でも照合できない改名先と省略された差分から指摘を追加できない", async () => {
  const { fetch } = gitLabFixture((path, data, headers) => {
    if (path !== gitLabDiffPath || !Array.isArray(data)) return;
    const [renamed, deleted] = data;
    return Response.json(
      [
        { ...renamed, new_path: "src/unrelated.ts" },
        { ...deleted, too_large: true, diff: "" },
      ],
      { headers },
    );
  });
  vi.stubGlobal("fetch", fetch);
  const review = await readGitLabReview(gitLabProject, 7);
  expect(review.discussions.filter((item) => item.fingerprint)).toEqual([]);
  expect(
    review.discussions.find(
      (item) => item.id === "gid://gitlab/Discussion/aaa",
    ),
  ).toMatchObject({ status: "unverified" });
  expect(
    review.discussions.find(
      (item) => item.id === "gid://gitlab/Discussion/ccc",
    ),
  ).toMatchObject({ status: "unverified" });
  expect(
    review.files.find((file) => file.status === "deleted")?.patch,
  ).toBeNull();
});

it("差分取得中に同じ SHA へ戻っても MR の更新を検出したら表示しない", async () => {
  const { fetch } = gitLabFixture((path, data) => {
    if (path !== gitLabEndpoint || typeof data !== "object" || !data) return;
    return Response.json({ ...data, updated_at: "2026-01-01T10:00:01.000Z" });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
    issue: "changed",
  });
});
