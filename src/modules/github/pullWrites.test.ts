import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Store } from "../../store.ts";
import { gitText } from "../git/cli.ts";
import { assertOwner } from "../git/worktrees.ts";
import { githubPull } from "./pulls.ts";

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
  baseRefOid: base,
  baseRefName: "main",
  isCrossRepository: false,
  isDraft: false,
  mergeable: "MERGEABLE",
  reviewDecision: "APPROVED",
  statusCheckRollup: [{ conclusion: "SUCCESS" }, { state: "SUCCESS" }],
  reviews: [],
};
const replies = (value: unknown) => ({ stdout: JSON.stringify(value) });
const readReply = (operation: "create" | "merge") =>
  replies(operation === "create" ? { object: { sha: head } } : [pr]);
const writes = () =>
  exec.mock.calls.filter(
    ([, args]) => args[0] === "pr" && ["create", "merge"].includes(args[1]),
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

it("確認済みの PR 番号と HEAD に限定して1回だけマージする", async () => {
  exec
    .mockResolvedValueOnce(readReply("merge"))
    .mockResolvedValueOnce({ stdout: "" });
  await expect(githubPull(store, id, merge)).resolves.toBeNull();
  expect(exec).toHaveBeenCalledTimes(2);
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
      "pr",
      "merge",
      "17",
      "--repo",
      "github.com/org/project",
      "--merge",
      "--match-head-commit",
      head,
    ],
  ]);
  expect(assertOwner).toHaveBeenCalledTimes(2);
});

it("ローカルのコミットが未 push なら作成しない", async () => {
  exec.mockResolvedValueOnce(replies({ object: { sha: other } }));
  await expect(githubPull(store, id, create)).rejects.toThrow("push");
  expect(exec).toHaveBeenCalledTimes(1);
  expect(writes()).toEqual([]);
});

it.each([
  ["PR 番号", { number: 18 }],
  ["HEAD", { headRefOid: other }],
  ["対象の版", { baseRefOid: other }],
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
      exec.mockImplementationOnce(async () => {
        change();
        return readReply(request.kind);
      });
      await expect(githubPull(store, id, request)).rejects.toThrow(
        /作業先|所有情報/,
      );
      expect(exec).toHaveBeenCalledTimes(1);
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
      exec.mockRejectedValueOnce(Error("internal transport failure"));
      await expect(githubPull(store, id, request)).rejects.toThrow(
        /^GitHub CLI の処理を確認できません。認証・通信と GitHub 上の結果を確認してください。$/,
      );
      expect(exec).toHaveBeenCalledTimes(phase === "送信" ? 2 : 1);
      expect(writes()).toHaveLength(phase === "送信" ? 1 : 0);
    },
  );
}
