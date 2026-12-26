import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { Store } from "../../store.ts";
import { gitText } from "../git/cli.ts";
import { assertOwner } from "../git/worktrees.ts";
import { githubPull, pullRequest } from "./pulls.ts";

type Cli = (
  bin: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<{ stdout: string }>;
const exec = vi.hoisted(() => vi.fn<Cli>());
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  // execFile supplies a custom promisified implementation returning {stdout,stderr}.
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: exec }) };
});
vi.mock("../git/cli.ts", () => ({ gitText: vi.fn() }));
vi.mock("../git/worktrees.ts", () => ({ assertOwner: vi.fn() }));

const id = "01234567-session",
  cwd = "/work/checkout",
  repo = "/work/project";
const head = "a".repeat(40),
  base = "b".repeat(40),
  other = "c".repeat(40);
const binding = { repository: "org/project", branch: "ade/topic", head };
const create = {
  ...binding,
  kind: "create",
  base: "main",
  title: "修正の確認",
  body: "本文\n$(echo test)",
} as const;
const merge = {
  ...binding,
  kind: "merge",
  method: "merge",
  base,
  baseName: "main",
  number: 17,
} as const;
const pr = {
  number: 17,
  title: "PR",
  url: "https://github.com/org/project/pull/17",
  headRefOid: head,
  headRefName: binding.branch,
  baseRefName: "main",
  isCrossRepository: false,
  isDraft: false,
  mergeable: "MERGEABLE",
  reviewDecision: "APPROVED",
  statusCheckRollup: [{ conclusion: "SUCCESS" }, { state: "SUCCESS" }],
  reviews: [],
};
const repoInfo = { full_name: binding.repository };
const detail = {
  number: pr.number,
  state: "open",
  draft: false,
  mergeable: true,
  head: { ref: pr.headRefName, sha: head, repo: repoInfo },
  base: { ref: pr.baseRefName, sha: base, repo: repoInfo },
};
const replies = (value: unknown) => ({ stdout: JSON.stringify(value) });
const readReply = (operation: "create" | "merge") =>
  replies(operation === "create" ? { object: { sha: head } } : [pr]);
const writes = () =>
  exec.mock.calls.filter(
    ([, args]) =>
      (args[0] === "pr" && ["create", "merge"].includes(args[1])) ||
      (args[0] === "api" && args.includes("PUT")),
  );
let store: Store;
let checkout: Record<string, string>;

beforeEach(() => {
  store = new Store(":memory:");
  store.add({
    id,
    repo,
    cwd,
    name: "topic",
    base,
    state: "ready",
    archived: 0,
  });
  checkout = {
    "remote get-url origin": "git@github.com:org/project.git",
    "branch --show-current": binding.branch,
    "rev-parse HEAD": head,
  };
  vi.mocked(gitText).mockImplementation(async (path, args) => {
    if (path !== cwd || !(args.join(" ") in checkout))
      throw Error("想定外の Git 呼び出し");
    return checkout[args.join(" ")];
  });
  vi.mocked(assertOwner).mockResolvedValue(undefined);
  exec.mockRejectedValue(Error("想定外の CLI 呼び出し"));
});
afterEach(() => {
  store.db.close();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("作成は対象ブランチの push を照合し、指定リポジトリへタイトルと本文を別引数で1回送る", async () => {
  vi.stubEnv("GIT_DIR", "/other");
  vi.stubEnv("GH_REPO", "other/other");
  exec
    .mockResolvedValueOnce(readReply("create"))
    .mockResolvedValueOnce({ stdout: "created" });
  await expect(githubPull(store, id, create)).resolves.toBeNull();
  expect(exec.mock.calls.map(([bin, args]) => [bin, ...args])).toEqual([
    ["gh", "api", "repos/org/project/git/ref/heads/ade/topic"],
    [
      "gh",
      "pr",
      "create",
      "--repo",
      "github.com/org/project",
      "--head",
      "ade/topic",
      "--base",
      "main",
      "--title",
      create.title,
      "--body",
      create.body,
    ],
  ]);
  expect(assertOwner).toHaveBeenCalledTimes(2);
  expect(assertOwner).toHaveBeenLastCalledWith(cwd, repo, "01234567");
  const options = exec.mock.calls[1][2];
  expect(options.cwd).toBe(cwd);
  expect(options.env.GH_REPO).toBeUndefined();
  expect(options.env.GIT_DIR).toBeUndefined();
  expect(options.env.GH_HOST).toBe("github.com");
});

it.each(["merge", "squash", "rebase"] as const)(
  "確認済みの PR 番号と HEAD に限定して %s で1回だけマージする",
  async (method) => {
    exec
      .mockResolvedValueOnce(readReply("merge"))
      .mockResolvedValueOnce(replies(detail))
      .mockResolvedValueOnce(readReply("merge"))
      .mockResolvedValueOnce(replies({ merged: true }));
    await expect(
      githubPull(store, id, { ...merge, method }),
    ).resolves.toBeNull();
    expect(exec).toHaveBeenCalledTimes(4);
    expect(exec.mock.calls[1][1]).toEqual([
      "api",
      "repos/org/project/pulls/17",
    ]);
    expect(exec.mock.calls[2][1]).toEqual(exec.mock.calls[0][1]);
    expect(exec.mock.calls[0][1]).toEqual([
      "pr",
      "list",
      "--repo",
      "github.com/org/project",
      "--head",
      "ade/topic",
      "--state",
      "open",
      "--limit",
      "2",
      "--json",
      expect.stringContaining("reviewDecision"),
    ]);
    expect(writes().map(([bin, args]) => [bin, ...args])).toEqual([
      [
        "gh",
        "api",
        "--method",
        "PUT",
        "repos/org/project/pulls/17/merge",
        "-f",
        "sha=" + head,
        "-f",
        "merge_method=" + method,
      ],
    ]);
    expect(assertOwner).toHaveBeenCalledTimes(2);
  },
);

it("ローカルのコミットが未 push なら作成しない", async () => {
  exec.mockResolvedValueOnce(replies({ object: { sha: other } }));
  await expect(githubPull(store, id, create)).rejects.toThrow("push");
  expect(exec).toHaveBeenCalledTimes(1);
  expect(writes()).toEqual([]);
});

it.each([
  ["PR 番号", { number: 18 }],
  ["HEAD", { headRefOid: other }],
  ["対象ブランチ", { baseRefName: "release" }],
  ["作業ブランチ", { headRefName: "other" }],
  ["フォーク", { isCrossRepository: true }],
  ["承認の撤回", { reviewDecision: "CHANGES_REQUESTED" }],
  [
    "CI の失敗",
    { statusCheckRollup: [{ conclusion: "SUCCESS" }, { state: "FAILURE" }] },
  ],
  ["CI の再実行", { statusCheckRollup: [{ status: "IN_PROGRESS" }] }],
  ["CI 未実施", { statusCheckRollup: [] }],
  [
    "CI 一覧の上限",
    { statusCheckRollup: Array(100).fill({ state: "SUCCESS" }) },
  ],
  ["ドラフト", { isDraft: true }],
  ["競合", { mergeable: "CONFLICTING" }],
] as const)("再取得時に%sを検出したらマージを送信しない", async (_, change) => {
  exec.mockResolvedValueOnce(replies([{ ...pr, ...change }]));
  await expect(githubPull(store, id, merge)).rejects.toThrow(/PR|フォーク/);
  expect(exec).toHaveBeenCalledTimes(1);
  expect(writes()).toEqual([]);
});

for (const request of [create, merge]) {
  const action = request.kind === "create" ? "作成" : "マージ";
  it.each([
    ["アーカイブ", () => store.archive(id, true)],
    [
      "リポジトリ変更",
      () =>
        store.db
          .prepare("UPDATE sessions SET repo=? WHERE id=?")
          .run("/different", id),
    ],
    [
      "作業先変更",
      () =>
        store.db
          .prepare("UPDATE sessions SET cwd=? WHERE id=?")
          .run("/different", id),
    ],
    [
      "リモート変更",
      () => {
        checkout["remote get-url origin"] = "https://github.com/org/other";
      },
    ],
    [
      "ブランチ変更",
      () => {
        checkout["branch --show-current"] = "other";
      },
    ],
    [
      "追加コミット",
      () => {
        checkout["rev-parse HEAD"] = other;
      },
    ],
    [
      "所有情報の消失",
      () => vi.mocked(assertOwner).mockRejectedValueOnce(Error("所有情報なし")),
    ],
  ] as const)(
    action + "の事前照合中に%sがあれば送信しない",
    async (_, change) => {
      if (request.kind === "merge")
        exec
          .mockResolvedValueOnce(readReply("merge"))
          .mockResolvedValueOnce(replies(detail));
      exec.mockImplementationOnce(async () => {
        change();
        return readReply(request.kind);
      });
      await expect(githubPull(store, id, request)).rejects.toThrow(
        /作業先|所有情報/,
      );
      expect(exec).toHaveBeenCalledTimes(request.kind === "merge" ? 3 : 1);
      expect(writes()).toEqual([]);
    },
  );
  it(
    action + "の開始前に指定版が変わっていれば GitHub に接続しない",
    async () => {
      await expect(
        githubPull(store, id, { ...request, head: other }),
      ).rejects.toThrow("作業先");
      expect(exec).not.toHaveBeenCalled();
    },
  );
  it.each(["照合", "送信"])(
    action + "の%sで通信に失敗しても自動再送や内部のエラー表示をしない",
    async (phase) => {
      if (phase === "送信") exec.mockResolvedValueOnce(readReply(request.kind));
      if (phase === "送信" && request.kind === "merge")
        exec
          .mockResolvedValueOnce(replies(detail))
          .mockResolvedValueOnce(readReply("merge"));
      exec.mockRejectedValueOnce(Error("internal transport failure"));
      await expect(githubPull(store, id, request)).rejects.toThrow(
        /^GitHub CLI の処理を確認できません。認証・通信と GitHub 上の結果を確認してください。$/,
      );
      expect(exec).toHaveBeenCalledTimes(
        phase === "照合" ? 1 : request.kind === "merge" ? 4 : 2,
      );
      expect(writes()).toHaveLength(phase === "送信" ? 1 : 0);
    },
  );
}

it("gh 2.46 の一覧フィールドだけを使い、対応する PR の REST 応答から比較元を取得する", async () => {
  exec
    .mockResolvedValueOnce(readReply("merge"))
    .mockResolvedValueOnce(replies(detail))
    .mockResolvedValueOnce(replies([]));
  const result = await githubPull(store, id, { kind: "read" });
  expect(result?.pr).toEqual({ ...pr, baseRefOid: base });
  expect(result?.mergeable).toBe(true);
  expect(exec.mock.calls[0][1].at(-1)?.split(",").sort()).toEqual(
    Object.keys(pr).sort(),
  );
  expect(exec.mock.calls.slice(1).map(([, args]) => args)).toEqual([
    ["api", "repos/org/project/pulls/17"],
    ["api", "repos/org/project/pulls/17/comments?per_page=100"],
  ]);
});

it.each([
  ["番号", { number: 18 }],
  ["クローズ", { state: "closed" }],
  ["ドラフト", { draft: true }],
  ["競合", { mergeable: false }],
  ["計算中", { mergeable: null }],
  ["作業版", { head: { ...detail.head, sha: other } }],
  ["作業元", { head: { ...detail.head, ref: "other" } }],
  [
    "フォーク",
    { head: { ...detail.head, repo: { full_name: "other/project" } } },
  ],
  ["対象版", { base: { ...detail.base, sha: other } }],
  ["対象ブランチ", { base: { ...detail.base, ref: "release" } }],
  [
    "対象リポジトリ",
    { base: { ...detail.base, repo: { full_name: "other/project" } } },
  ],
] as const)("REST で%sの変化を検出したらマージしない", async (_, change) => {
  exec
    .mockResolvedValueOnce(readReply("merge"))
    .mockResolvedValueOnce(replies({ ...detail, ...change }));
  await expect(githubPull(store, id, merge)).rejects.toThrow(/PR/);
  expect(exec).toHaveBeenCalledTimes(2);
  expect(writes()).toEqual([]);
});

it.each([
  ["承認の撤回", { reviewDecision: "CHANGES_REQUESTED" }],
  ["CI の再実行", { statusCheckRollup: [{ status: "IN_PROGRESS" }] }],
  ["PR の差し替え", { number: 18 }],
  ["ブランチの変更", { baseRefName: "release" }],
  ["新しいコミット", { headRefOid: other }],
] as const)("REST 照合後に%sを検知したらマージしない", async (_, change) => {
  exec
    .mockResolvedValueOnce(readReply("merge"))
    .mockResolvedValueOnce(replies(detail))
    .mockResolvedValueOnce(replies([{ ...pr, ...change }]));
  await expect(githubPull(store, id, merge)).rejects.toThrow(/PR/);
  expect(exec).toHaveBeenCalledTimes(3);
  expect(writes()).toEqual([]);
});

it.each(["REST", "承認と CI の再確認"])(
  "%s の通信失敗時は再試行もマージもしない",
  async (stage) => {
    exec.mockResolvedValueOnce(readReply("merge"));
    if (stage !== "REST") exec.mockResolvedValueOnce(replies(detail));
    exec.mockRejectedValueOnce(Error("offline"));
    await expect(githubPull(store, id, merge)).rejects.toThrow(/GitHub CLI/);
    expect(exec).toHaveBeenCalledTimes(stage === "REST" ? 2 : 3);
    expect(writes()).toEqual([]);
  },
);

it("PR がないブランチは REST で照合せず作成画面を表示できる", async () => {
  exec.mockResolvedValueOnce(replies([]));
  await expect(githubPull(store, id, { kind: "read" })).resolves.toEqual({
    ...binding,
    pr: null,
    mergeable: false,
    comments: [],
  });
  expect(exec).toHaveBeenCalledTimes(1);
});

it.each([undefined, "", "admin", "--auto"])(
  "未選択または不正なマージ方式 %s を拒否する",
  (method) => {
    expect(pullRequest.safeParse({ ...merge, method }).success).toBe(false);
  },
);

function prepareMerge() {
  return exec
    .mockResolvedValueOnce(readReply("merge"))
    .mockResolvedValueOnce(replies(detail))
    .mockResolvedValueOnce(readReply("merge"));
}

it.each(['{"merged":false}', '{"merged":"true"}', "{}", "invalid"])(
  "マージ完了を確認できない応答 %s では GitHub に誘導し再送しない",
  async (stdout) => {
    prepareMerge().mockResolvedValueOnce({ stdout });
    await expect(githubPull(store, id, merge)).rejects.toThrow(/GitHub/);
    expect(exec).toHaveBeenCalledTimes(4);
    expect(writes()).toHaveLength(1);
  },
);

it.each([true, false])(
  "同じ PR への別方式の並行送信を拒否し、完了後は解放する（成功=%s）",
  async (merged) => {
    const sent = deferred<void>();
    const reply = deferred<{ stdout: string }>();
    prepareMerge().mockImplementationOnce(() => {
      sent.resolve();
      return reply.promise;
    });
    const first = githubPull(store, id, merge);
    await sent.promise;
    const repository = "ORG/Project";
    checkout["remote get-url origin"] = "https://github.com/" + repository;
    const second = { ...merge, repository, method: "squash" as const };
    try {
      await expect(githubPull(store, id, second)).rejects.toThrow(/処理中/);
      expect(exec).toHaveBeenCalledTimes(4);
      expect(writes()).toHaveLength(1);
    } finally {
      reply.resolve(replies({ merged }));
      const success = await first.then(
        () => true,
        () => false,
      );
      expect(success).toBe(merged);
    }
    exec.mockResolvedValueOnce(replies([]));
    await expect(githubPull(store, id, second)).rejects.toThrow(/再取得/);
    expect(exec).toHaveBeenCalledTimes(5);
  },
);

it("行番号がないファイル単位のコメントも PR と一緒に取得できる", async () => {
  const comment = {
    path: "file.ts",
    subject_type: "file",
    body: "確認",
    user: null,
  };
  exec
    .mockResolvedValueOnce(readReply("merge"))
    .mockResolvedValueOnce(replies(detail))
    .mockResolvedValueOnce(replies([comment]));
  const result = await githubPull(store, id, { kind: "read" });
  expect(result?.pr?.number).toBe(pr.number);
  expect(result?.comments).toEqual([
    { path: "file.ts", body: "確認", user: null, line: null },
  ]);
});
