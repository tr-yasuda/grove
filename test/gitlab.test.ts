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

function withFixture(override: Parameters<typeof gitLabFixture>[0]) {
  const { fetch, paths } = gitLabFixture(override);
  vi.stubGlobal("fetch", fetch);
  return paths;
}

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

it.each([
  ["iid", 8],
  ["target_project_id", 30],
  ["web_url", "https://gitlab.com/other/settings/-/merge_requests/7"],
  ["sha", "d".repeat(40)],
])(
  "異なる MR を指す REST 応答（%s）から差分を取得しない",
  async (field, value) => {
    const paths = withFixture((path, data) => {
      if (
        path.includes("/merge_requests/7") &&
        path !== gitLabEndpoint &&
        !path.includes("/diffs")
      )
        return Response.json({ ...(data as object), [field]: value });
    });
    await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
      issue: "changed",
    });
    expect(paths).toEqual([
      `/api/v4/projects/${encodeURIComponent(gitLabProject)}/merge_requests/7`,
    ]);
  },
);

it.each([
  ["1000+", "size"],
  ["481", "size"],
  ["unknown", "incomplete"],
])(
  "確認できない変更ファイル数 %s では差分取得に進まない",
  async (changes_count, issue) => {
    const paths = withFixture((path, data) => {
      if (path.includes("/merge_requests/7") && !path.includes("/diffs"))
        return Response.json({ ...(data as object), changes_count });
    });
    await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
      issue,
    });
    expect(paths).toHaveLength(1);
  },
);

it.each([
  ["x-page", "2"],
  ["x-per-page", "25"],
  ["x-next-page", "2"],
  ["x-total", "3"],
])(
  "ページ情報 %s が取得条件と食い違う場合は会話を取り込まない",
  async (header, value) => {
    const paths = withFixture((path, data, headers) => {
      if (path !== gitLabDiffPath) return;
      headers.set(header, value);
      return Response.json(data, { headers });
    });
    await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
      issue: "incomplete",
    });
    expect(paths.at(-1)).toBe(gitLabDiffPath);
    expect(paths).toHaveLength(2);
  },
);

it("同じ変更前後のパスを持つファイルが複数あれば照合先を採用しない", async () => {
  const paths = withFixture((path, data, headers) => {
    if (path !== gitLabDiffPath || !Array.isArray(data)) return;
    return Response.json([data[0], data[0]], { headers });
  });
  await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
    issue: "incomplete",
  });
  expect(paths).toHaveLength(2);
});

it.each([
  ["不正なヘッダー", '@@ -4,3 +4,3 @\n+export const defaultLocale = "ja";\n'],
  ["空のハンク", "@@ -4,0 +4,0 @@\n"],
  [
    "範囲外の行番号",
    '@@ -9007199254740992 +5 @@\n-old\n+export const defaultLocale = "ja";\n',
  ],
  [
    "古い行数を超える削除",
    '@@ -4,0 +5 @@\n-old\n+export const defaultLocale = "ja";\n',
  ],
  [
    "新しい行数を超える追加",
    '@@ -4 +5,0 @@\n+export const defaultLocale = "ja";\n-old\n',
  ],
  [
    "ハンクの重複",
    '@@ -4 +5 @@\n-old\n+export const defaultLocale = "ja";\n@@ -4 +6 @@\n-old\n+same\n',
  ],
  [
    "新しい側のハンクの重複",
    '@@ -4 +5 @@\n-old\n+export const defaultLocale = "ja";\n@@ -5 +5 @@\n-old\n+same\n',
  ],
  [
    "途中で切れたハンク",
    '@@ -4,2 +5,2 @@\n-old\n+export const defaultLocale = "ja";\n',
  ],
])(
  "改名先のファイルに%sがある場合、行を照合済みにしない",
  async (_reason, diff) => {
    withFixture((path, data, headers) => {
      if (path !== gitLabDiffPath || !Array.isArray(data)) return;
      return Response.json([{ ...data[0], diff }, data[1]], { headers });
    });
    const review = await readGitLabReview(gitLabProject, 7);
    expect(review.files[0]).toEqual({
      oldPath: gitLabOldPath,
      newPath: gitLabNewPath,
      status: "renamed",
      patch: null,
    });
    expect(review.discussions[0]).toMatchObject({
      id: "gid://gitlab/Discussion/aaa",
      status: "unverified",
    });
    expect(review.discussions[0].fingerprint).toBeUndefined();
    expect(review.discussions[2].status).toBe("current");
  },
);

it("末尾の改行がない差分でも指定された変更後の行と本文を照合する", async () => {
  const diff =
    '@@ -4 +5 @@\n-old\n+export const defaultLocale = "ja";\n\\ No newline at end of file\n';
  withFixture((path, data, headers) => {
    if (path !== gitLabDiffPath || !Array.isArray(data)) return;
    return Response.json([{ ...data[0], diff }, data[1]], { headers });
  });
  const review = await readGitLabReview(gitLabProject, 7);
  expect(review.files[0].patch).toBe(diff);
  expect(review.discussions[0]).toMatchObject({
    id: "gid://gitlab/Discussion/aaa",
    status: "current",
    location: {
      oldPath: gitLabOldPath,
      newPath: gitLabNewPath,
      lines: [
        { marker: "+", newLine: 5, text: 'export const defaultLocale = "ja";' },
      ],
    },
  });
});

it.each([
  ["id", "gid://gitlab/Discussion/another"],
  ["resolved", true],
])(
  "返信の取得時に会話の %s が変わった場合は取得結果を返さない",
  async (field, value) => {
    const paths = withFixture((path, data) => {
      if (path !== gitLabGraphReplies) return;
      const reply = data as {
        data: { note: { discussion: Record<string, unknown> } };
      };
      reply.data.note.discussion[field] = value;
      return Response.json(reply);
    });
    await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
      issue: "changed",
    });
    expect(paths.at(-1)).toBe(gitLabGraphReplies);
  },
);

it.each([
  ["返信が空", []],
  [
    "親コメントの ID を再利用",
    [
      {
        id: "gid://gitlab/DiffNote/24",
        body: gitLabReply,
        system: false,
        position: null,
        author: null,
      },
    ],
  ],
])("返信ページで%sの場合、会話の一部を表示しない", async (_reason, nodes) => {
  const paths = withFixture((path, data) => {
    if (path !== gitLabGraphReplies) return;
    const reply = data as {
      data: { note: { discussion: { notes: { nodes: unknown[] } } } };
    };
    reply.data.note.discussion.notes.nodes = nodes;
    return Response.json(reply);
  });
  await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
    issue: "incomplete",
  });
  expect(paths.at(-1)).toBe(gitLabGraphReplies);
});

it.each([
  [
    "GitLab が応答しない",
    () => {
      throw Error("connection reset");
    },
    "request",
  ],
  [
    "公開されていない",
    () => new Response("not published", { status: 404 }),
    "unavailable",
  ],
  ["応答本文がない", () => new Response(null), "request"],
  ["不正な UTF-8", () => new Response(Uint8Array.of(0xff)), "incomplete"],
  ["不正な JSON", () => new Response("{"), "incomplete"],
  [
    "合計容量を超える",
    () => new Response(new Uint8Array(8 * 1024 * 1024)),
    "size",
  ],
] satisfies [string, () => Response, string][])(
  "MR 取得中に%s場合は不完全な結果を返さない",
  async (_name, response, issue) => {
    const paths = withFixture((path) => {
      if (path === gitLabDiffPath) return response();
    });
    await expect(readGitLabReview(gitLabProject, 7)).rejects.toMatchObject({
      issue,
    });
    expect(paths).toHaveLength(2);
  },
);

it("指摘の照合前にアーカイブした場合は GitLab.com を再照会しない", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-gitlab-draft-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const { repo } = gitLabFixtureRepo(scratch);
  const service = new Service(":memory:", () => {});
  try {
    const session = await service.create(repo, "設定確認");
    const paths = withFixture(undefined);
    const read = await service.api.gitlabReview(session.id, gitLabProject, 7);
    if ("issue" in read) throw Error(read.issue);
    const fingerprint = read.discussions[0].fingerprint;
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    service.api.archive(session.id, true);
    const initial = [...paths];
    await expect(
      service.api.gitlabDraft(
        session.id,
        gitLabProject,
        7,
        [fingerprint!],
        "en",
      ),
    ).resolves.toEqual({
      issue: "archived",
    });
    expect(paths).toEqual(initial);
  } finally {
    service.store.db.close();
    rmSync(scratch, { force: true, recursive: true });
  }
});

it("MR の取得中に remote が削除された場合、照合済みの会話を表示しない", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-gitlab-remote-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const { repo, git } = gitLabFixtureRepo(scratch);
  const service = new Service(":memory:", () => {});
  try {
    const session = await service.create(repo, "設定確認");
    const paths = withFixture((path) => {
      if (path === gitLabEndpoint) git("remote", "remove", "origin");
    });
    await expect(
      service.api.gitlabReview(session.id, gitLabProject, 7),
    ).resolves.toEqual({
      issue: "remote",
    });
    expect(paths.at(-1)).toBe(gitLabEndpoint);
    const completed = [...paths];
    await expect(
      service.api.gitlabReview(session.id, gitLabProject, 7),
    ).resolves.toEqual({
      issue: "remote",
    });
    expect(paths).toEqual(completed);
  } finally {
    service.store.db.close();
    rmSync(scratch, { force: true, recursive: true });
  }
});

it("指摘の再照合中にアーカイブした場合は下書き用の本文を返さない", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-gitlab-archive-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const { repo } = gitLabFixtureRepo(scratch);
  const service = new Service(":memory:", () => {});
  try {
    const session = await service.create(repo, "設定確認");
    withFixture(undefined);
    const read = await service.api.gitlabReview(session.id, gitLabProject, 7);
    if ("issue" in read) throw Error(read.issue);
    const fingerprint = read.discussions[0].fingerprint;
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const paths = withFixture((path) => {
      if (path === gitLabEndpoint) service.api.archive(session.id, true);
    });
    await expect(
      service.api.gitlabDraft(
        session.id,
        gitLabProject,
        7,
        [fingerprint!],
        "ja",
      ),
    ).resolves.toEqual({
      issue: "archived",
    });
    expect(paths.at(-1)).toBe(gitLabEndpoint);
    expect(service.store.get(session.id).archived).toBe(1);
  } finally {
    service.store.db.close();
    rmSync(scratch, { force: true, recursive: true });
  }
});

it("英語の下書きは削除前の位置と改名前後を記載し、サイズ超過時に一部だけ返さない", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-gitlab-draft-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const { repo } = gitLabFixtureRepo(scratch);
  const service = new Service(":memory:", () => {});
  try {
    const session = await service.create(repo, "設定確認");
    const longReply = "あ".repeat(44_000);
    withFixture((path, data) => {
      if (path === gitLabGraphReplies)
        return new Response(
          JSON.stringify(data).replace(gitLabReply, longReply),
        );
    });
    const read = await service.api.gitlabReview(session.id, gitLabProject, 7);
    if ("issue" in read) throw Error(read.issue);
    const first = read.discussions[0].fingerprint;
    const removal = read.discussions[2].fingerprint;
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(removal).toMatch(/^[a-f0-9]{64}$/);
    await expect(
      service.api.gitlabDraft(
        session.id,
        gitLabProject,
        7,
        [first!, removal!],
        "en",
      ),
    ).resolves.toEqual({ issue: "draft-size" });
    const removalDraft = await service.api.gitlabDraft(
      session.id,
      gitLabProject,
      7,
      [removal!],
      "en",
    );
    expect(removalDraft).toContain(
      "Before src/obsolete.ts:1\n-export const readLegacySettings = false;",
    );
    expect(removalDraft).toContain(
      "Diff version · base " + gitLabRefs.base_sha,
    );
    expect(removalDraft).not.toContain("After src/obsolete.ts");
    expect(removalDraft).not.toContain(gitLabComment);
    withFixture(undefined);
    const refreshed = await service.api.gitlabReview(
      session.id,
      gitLabProject,
      7,
    );
    if ("issue" in refreshed) throw Error(refreshed.issue);
    const renameDraft = await service.api.gitlabDraft(
      session.id,
      gitLabProject,
      7,
      [refreshed.discussions[0].fingerprint!],
      "en",
    );
    expect(renameDraft).toContain(
      `After ${gitLabNewPath}:5\nRename "${gitLabOldPath}" → "${gitLabNewPath}"`,
    );
    expect(renameDraft).toContain(`> ${gitLabComment}\n> ${gitLabReply}`);
  } finally {
    service.store.db.close();
    rmSync(scratch, { force: true, recursive: true });
  }
});
