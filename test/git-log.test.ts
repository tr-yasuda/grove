import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

describe("Git のコミット履歴", () => {
  let directory: string;
  let repo: string;
  let service: Service;
  let previousWorktrees: string | undefined;
  beforeEach(async () => {
    for (const name of Object.keys(process.env))
      if (/^GIT_/i.test(name)) vi.stubEnv(name, undefined);
    directory = await mkdtemp(join(tmpdir(), "grove-git-log-"));
    vi.stubEnv("HOME", directory);
    vi.stubEnv("XDG_CONFIG_HOME", join(directory, "config"));
    repo = join(directory, "repo");
    previousWorktrees = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(directory, "trees");
    execFileSync("git", ["init", "-qb", "main", "--template=", repo]);
    service = new Service(join(directory, "sessions.sqlite"), () => {});
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    await service.shutdown();
    service.store.db.close();
    await rm(directory, { recursive: true, force: true });
  });

  function git(...args: string[]) {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  }

  async function commit(
    subject: string,
    text: string,
    author?: string,
    date?: string,
  ) {
    await writeFile(join(repo, "rates.txt"), text + "\n");
    git("add", "rates.txt");
    git(
      ...testGitIdentity,
      "commit",
      "-qm",
      subject,
      ...(author ? [`--author=${author}`] : []),
      ...(date ? [`--date=${date}`] : []),
    );
    return git("rev-parse", "HEAD");
  }

  function call(method: string, ...args: unknown[]) {
    return dispatchDesktopRequest(
      {
        ...service.api,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        choose: async () => repo,
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      method,
      args,
    );
  }

  it("行の追加や削除があれば同じ文の別の行に履歴を移さず、選び直した版を保つ", async () => {
    const first = await commit("通常料金", "same\nold");
    const tip = await commit("翌日料金", "same\nsame");
    const session = await service.api.create(repo, "行を調べる");
    const lookup = (
      source: string,
      start: number,
      end: number,
      revision: string | null = null,
    ) =>
      call(
        "gitSelectionHistory",
        session.id,
        "rates.txt",
        { tip: revision, source, start, end },
        crypto.randomUUID(),
      );
    expect(await lookup("same\n", 1, 1)).toEqual({
      kind: "choose",
      head: "same\nsame\n",
      tip,
    });
    expect(await lookup("header\nsame\nsame\n", 3, 3)).toEqual({
      kind: "choose",
      head: "same\nsame\n",
      tip,
    });
    expect(await lookup("same\r\nsame\r\n", 1, 1)).toMatchObject({
      kind: "history",
      tip,
      commits: [{ id: first }],
    });
    execFileSync(
      "git",
      [...testGitIdentity, "commit", "--allow-empty", "-qm", "後の変更"],
      { cwd: session.cwd },
    );
    expect(await lookup("same\nsame\n", 2, 2, tip)).toMatchObject({
      kind: "history",
      tip,
      commits: [{ id: tip }, { id: first }],
    });
    expect(await lookup("same\nsame\n", 2, 3, tip)).toEqual({ kind: "range" });
    expect(await lookup("same\nsame\n", 2, 1, tip)).toEqual({ kind: "range" });
    expect(() => lookup("same\nsame\n", 0, 1)).toThrow(/引数が不正/);
  });

  it.each([
    ["NUL", Buffer.from([0])],
    ["不正な UTF-8", Buffer.from([255])],
    ["8 MiB 超", Buffer.alloc(8 * 1024 * 1024 + 1, 65)],
  ] as const)(
    "HEAD が %s なら編集中のテキストを代わりに使わず対象外と伝える",
    async (_, bytes) => {
      await writeFile(join(repo, "rates.txt"), bytes);
      git("add", "rates.txt");
      git(...testGitIdentity, "commit", "-qm", "料金表を用意");
      const session = await service.api.create(repo, "料金表");
      expect(
        await call(
          "gitSelectionHistory",
          session.id,
          "rates.txt",
          { tip: null, source: "100", start: 1, end: 1 },
          crypto.randomUUID(),
        ),
      ).toEqual({ kind: "unsupported" });
    },
  );
  it("HEAD の空ファイルに行を書き始めても、選べない行を案内しない", async () => {
    await writeFile(join(repo, "rates.txt"), "");
    git("add", "rates.txt");
    git(...testGitIdentity, "commit", "-qm", "料金表を用意");
    const session = await service.api.create(repo, "空の料金表");
    for (const source of ["", "100"])
      expect(
        await call(
          "gitSelectionHistory",
          session.id,
          "rates.txt",
          { tip: null, source, start: 1, end: 1 },
          crypto.randomUUID(),
        ),
      ).toEqual({ kind: "empty" });
  });
  it("コミット前の新規ファイルと Git が行として扱えない単独 CR を区別する", async () => {
    await commit("料金", "old\rvalue");
    const session = await service.api.create(repo, "料金の行を確認する");
    const selection = { tip: null, source: "old\rvalue\n", start: 1, end: 1 };
    expect(
      await call(
        "gitSelectionHistory",
        session.id,
        "rates.txt",
        selection,
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "unsupported" });
    expect(
      await call(
        "gitSelectionHistory",
        session.id,
        "new.txt",
        selection,
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "missing" });
  });
  it("履歴順と著者日時が前後しても期間とほかの条件のすべてで絞り込む", async () => {
    const first = await commit(
      "料金の調査開始",
      "100",
      undefined,
      "2026-12-28T00:00:00+09:00",
    );
    const after = await commit(
      "料金の期間終了",
      "200",
      undefined,
      "2026-12-29T00:00:00+09:00",
    );
    const before = await commit(
      "料金の開始直前",
      "300",
      undefined,
      "2026-12-27T23:59:59+09:00",
    );
    await commit(
      "料金の修正",
      "400",
      "別の著者 <other@example.org>",
      "2026-12-28T10:00:00+09:00",
    );
    await commit("社内試算", "500", undefined, "2026-12-28T11:00:00+09:00");
    await writeFile(join(repo, "notes.txt"), "料金の補足\n");
    git("add", "notes.txt");
    git(
      ...testGitIdentity,
      "commit",
      "-qm",
      "料金の補足",
      "--date=2026-12-28T12:00:00+09:00",
    );
    const tip = await commit(
      "料金の終了直前",
      "600",
      undefined,
      "2026-12-28T09:59:59-05:00",
    );
    const session = await service.api.create(repo, "料金の変更日を調べる");
    const criteria = {
      tip,
      path: "rates.txt",
      author: "TEST@EXAMPLE.ORG",
      query: "料金",
    };
    const dates = {
      from: "2026-12-28",
      through: "2026-12-28",
      timeZone: "Asia/Tokyo",
    };

    await expect(
      call(
        "gitCommitHistorySearch",
        session.id,
        { ...criteria, dates },
        null,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({
      commits: [{ id: tip }, { id: first }],
      next: null,
    });
    for (const { range, ids } of [
      { range: { ...dates, through: "" }, ids: [tip, after, first] },
      { range: { ...dates, from: "" }, ids: [tip, before, first] },
    ])
      await expect(
        call(
          "gitCommitHistorySearch",
          session.id,
          { ...criteria, dates: range },
          null,
          crypto.randomUUID(),
        ),
      ).resolves.toMatchObject({
        commits: ids.map((id) => ({ id })),
        next: null,
      });
  });

  it("タイムゾーンの変更で暦日が戻るときも表示する日付に沿って履歴を絞る", async () => {
    const first = await commit(
      "最初の11月1日",
      "100",
      undefined,
      "2009-11-01T03:00:00Z",
    );
    await commit("10月31日に戻る", "200", undefined, "2009-11-01T03:05:00Z");
    const tip = await commit(
      "再び11月1日",
      "300",
      undefined,
      "2009-11-01T04:00:00Z",
    );
    const session = await service.api.create(
      repo,
      "日付が戻る地域の履歴を調べる",
    );
    await expect(
      call(
        "gitCommitHistorySearch",
        session.id,
        {
          tip,
          path: null,
          query: "",
          author: "",
          dates: {
            from: "2009-11-01",
            through: "2009-11-01",
            timeZone: "America/Goose_Bay",
          },
        },
        null,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({
      commits: [{ id: tip }, { id: first }],
      next: null,
    });
  });

  it("期間を絞った履歴を続けて読み、期間が変わった場合は追記を止める", async () => {
    const root = await commit(
      "最初の料金",
      "100",
      undefined,
      "2026-12-27T00:00:00Z",
    );
    const subjects = Array.from({ length: 153 }, (_, index) => `料金 ${index}`);
    const matching = subjects.filter(
      (_, index) => index !== 1 && index !== 151,
    );
    const commits = subjects.map((subject, index) => {
      const day = index === 1 || index === 151 ? 30 : 28;
      const authoredAt = Date.UTC(2026, 11, day) / 1000;
      return [
        "commit refs/heads/main",
        `author Test <test@example.org> ${authoredAt} +0000`,
        `committer Test <test@example.org> ${authoredAt} +0000`,
        `data ${Buffer.byteLength(subject)}`,
        subject,
        ...(index === 0 ? [`from ${root}`] : []),
        "",
      ].join("\n");
    });
    execFileSync("git", ["fast-import", "--quiet"], {
      cwd: repo,
      input: commits.join("\n") + "\n",
    });
    const tip = git("rev-parse", "HEAD");
    const session = await service.api.create(
      repo,
      "料金を確認した日の履歴を調べる",
    );
    const criteria = {
      tip,
      path: null,
      query: "",
      author: "",
      dates: { from: "2026-12-28", through: "2026-12-28", timeZone: "UTC" },
    };
    const first = await service.api.gitCommitHistorySearch(
      session.id,
      criteria,
      null,
      crypto.randomUUID(),
    );
    expect(first.commits).toHaveLength(150);
    expect(first.next).toMatchObject({
      position: 153,
      boundary: git("rev-parse", "HEAD~152"),
    });
    const next = await service.api.gitCommitHistorySearch(
      session.id,
      criteria,
      first.next,
      crypto.randomUUID(),
    );
    expect(next.next).toBeNull();
    expect(
      [...first.commits, ...next.commits].map(({ subject }) => subject),
    ).toEqual(matching.toReversed());

    for (const changedDates of [
      { ...criteria.dates, from: "2026-12-27" },
      { ...criteria.dates, through: "2026-12-29" },
      { ...criteria.dates, timeZone: "Europe/London" },
    ])
      await expect(
        service.api.gitCommitHistorySearch(
          session.id,
          { ...criteria, dates: changedDates },
          first.next,
          crypto.randomUUID(),
        ),
      ).resolves.toMatchObject({ changed: true, commits: [], next: null });
  });

  it("指定したタグの版から到達できる履歴を表示し、作業ツリーに触れない", async () => {
    const root = await commit("最初の料金", "100");
    const release = await commit("料金を変更", "200");
    git(...testGitIdentity, "tag", "-a", "release", "-m", "Release");
    git("branch", "incoming");
    const head = await commit("次回の料金", "300");
    const session = await service.api.create(repo, "料金の調査");
    await writeFile(join(repo, "rates.txt"), "元の作業内容\n");
    git("add", "rates.txt");
    await writeFile(join(session.cwd, "rates.txt"), "セッションの作業内容\n");
    const indexPath = (cwd: string) =>
      execFileSync(
        "git",
        ["rev-parse", "--path-format=absolute", "--git-path", "index"],
        {
          cwd,
          encoding: "utf8",
        },
      ).trim();
    const originalIndex = await readFile(indexPath(repo));
    const sessionIndex = await readFile(indexPath(session.cwd));

    await expect(
      call(
        "gitCommitHistory",
        session.id,
        "refs/tags/release",
        null,
        "00000000-0000-4000-8000-000000000001",
      ),
    ).resolves.toMatchObject({
      tip: release,
      commits: [
        { id: release, subject: "料金を変更" },
        { id: root, subject: "最初の料金" },
      ],
    });
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(await readFile(indexPath(repo))).toEqual(originalIndex);
    expect(await readFile(indexPath(session.cwd))).toEqual(sessionIndex);
    expect(await readFile(join(repo, "rates.txt"), "utf8")).toBe(
      "元の作業内容\n",
    );
    expect(await readFile(join(session.cwd, "rates.txt"), "utf8")).toBe(
      "セッションの作業内容\n",
    );
  });
  it("削除済みの呼び出しを追加・削除行と出現数で探し、該当ファイルから親との差分を読む", async () => {
    const root = await commit("初期設定", "rate(10)");
    const edited = await commit("変更", "rate(20)");
    await writeFile(join(repo, "other.txt"), "100\n");
    git("add", "other.txt");
    const removed = await commit("移行", "price(20)");
    const tip = await commit("rate(", "price(30)");
    const session = await service.api.create(repo, "以前の料金を確認");
    const request = crypto.randomUUID();
    const lines = { mode: "lines", text: "rate(" };
    const criteria = { tip, path: null, query: "", author: "" };
    const lookup = (code: unknown) =>
      call(
        "gitCommitHistorySearch",
        session.id,
        { ...criteria, code },
        null,
        request,
      );
    await expect(lookup(lines)).resolves.toMatchObject({
      commits: [{ id: removed }, { id: edited }, { id: root }],
      next: null,
    });
    await expect(lookup({ ...lines, mode: "count" })).resolves.toMatchObject({
      commits: [{ id: removed }, { id: root }],
    });
    await expect(
      call("gitCommitHistoryChanges", session.id, removed, request, lines),
    ).resolves.toMatchObject({
      before: edited,
      after: removed,
      matchingPaths: ["rates.txt"],
      files: [{ path: "other.txt" }, { path: "rates.txt" }],
    });
    await expect(
      call(
        "gitCommitHistoryFile",
        session.id,
        edited,
        removed,
        "rates.txt",
        "rates.txt",
        request,
      ),
    ).resolves.toEqual({ before: "rate(20)\n", after: "price(20)\n" });
  });
  it("参照が移動しても選んだコミットを実際の親と比較し、ルートは空のツリーと比較する", async () => {
    const root = await commit("最初の料金", "100");
    const release = await commit("料金を変更", "200");
    git("branch", "incoming");
    const head = await commit("次回の料金", "300");
    const session = await service.api.create(repo, "料金の調査");
    const request = "00000000-0000-4000-8000-000000000001";
    await expect(
      call(
        "gitCommitHistory",
        session.id,
        "refs/heads/incoming",
        null,
        request,
      ),
    ).resolves.toMatchObject({ tip: release });
    git("update-ref", "refs/heads/incoming", head);

    await expect(
      call("gitCommitHistoryChanges", session.id, release, request),
    ).resolves.toMatchObject({
      before: root,
      after: release,
      files: [{ status: "M", path: "rates.txt" }],
    });
    await expect(
      call(
        "gitCommitHistoryFile",
        session.id,
        root,
        release,
        "rates.txt",
        "rates.txt",
        request,
      ),
    ).resolves.toEqual({ before: "100\n", after: "200\n" });
    await expect(
      call("gitCommitHistoryChanges", session.id, root, request),
    ).resolves.toMatchObject({
      root: true,
      after: root,
      files: [{ status: "A", path: "rates.txt" }],
    });
  });
  it("同じパスの削除と再追加を表示し、似たパスや未変更のコミットを除く", async () => {
    const added = await commit("元の追加", "100");
    git("rm", "rates.txt");
    git(...testGitIdentity, "commit", "-qm", "削除");
    const removed = git("rev-parse", "HEAD");
    await writeFile(join(repo, "rates1.txt"), "似た名前の別ファイル\n");
    git("add", "rates1.txt");
    git(...testGitIdentity, "commit", "-qm", "別ファイル");
    const addedAgain = await commit("再追加", "300");
    const session = await service.api.create(repo, "料金の調査");
    const result = await service.api.gitCommitHistory(
      session.id,
      "HEAD",
      "rates.txt",
      crypto.randomUUID(),
    );
    expect(result.commits.map(({ id }) => id)).toEqual([
      addedAgain,
      removed,
      added,
    ]);
  });

  it("同名の著者をメールで区別し、パスと空白区切りの検索条件を両方適用する", async () => {
    const first = await commit(
      "料金を公開",
      "100",
      "料金担当 <former@example.org>",
    );
    const second = await commit(
      "料金を改定",
      "200",
      "料金担当 <current+rates@example.org>",
    );
    await writeFile(join(repo, "adjustments.txt"), "2026年\n");
    git("add", "adjustments.txt");
    git(
      ...testGitIdentity,
      "commit",
      "--author=料金担当 <current+rates@example.org>",
      "-qm",
      "料金を調整",
    );
    const tip = git("rev-parse", "HEAD");
    const session = await service.api.create(repo, "料金の担当者を確認");

    const criteria = {
      tip,
      path: "rates.txt",
      query: "料金担当  料金",
      author: "料金担当",
    };
    await expect(
      service.api.gitCommitHistorySearch(
        session.id,
        criteria,
        null,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({
      commits: [
        {
          id: second,
          author: "料金担当",
          authorEmail: "current+rates@example.org",
        },
        { id: first, author: "料金担当", authorEmail: "former@example.org" },
      ],
      next: null,
    });
    await expect(
      service.api.gitCommitHistorySearch(
        session.id,
        {
          ...criteria,
          query: `料金  ${second.slice(0, 12).toUpperCase()}`,
          author: "料金担当",
        },
        null,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ commits: [{ id: second }], next: null });
    await expect(
      service.api.gitCommitHistorySearch(
        session.id,
        { ...criteria, author: "CURRENT+rates@" },
        null,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ commits: [{ id: second }], next: null });
  });

  it("選択したコミットを含むブランチだけを取得し、別の作業先で参照が動いた後に再検索できる", async () => {
    const base = await commit("以前の料金", "100");
    const release = await commit("新しい料金", "200");
    git("branch", "review", base);
    git("update-ref", "refs/remotes/origin/release", release);
    const session = await service.api.create(repo, "配布先");
    const branches = () =>
      call("gitContainingBranches", session.id, release, crypto.randomUUID());
    const first = await branches();
    expect(first).toMatchObject({
      local: expect.arrayContaining(["main"]),
      remote: ["origin/release"],
      shallow: false,
    });
    expect(first).toMatchObject({
      local: expect.not.arrayContaining(["review"]),
    });
    git("branch", "-f", "review", release);
    await expect(branches()).resolves.toMatchObject({
      local: expect.arrayContaining(["main", "review"]),
    });
  });

  it("両先端を固定し、参照が動いても逆方向の固有コミットを同じ版で調べられる", async () => {
    const base = await commit("共通の料金", "100");
    git("switch", "-qc", "review");
    const topic = await commit("提案", "200");
    git("switch", "-q", "main");
    const current = await commit("現在", "150");
    const session = await service.api.create(repo, "比較");
    const compare = (before: string, after: string, side: string) =>
      call(
        "gitExclusiveCommits",
        session.id,
        before,
        after,
        side,
        null,
        crypto.randomUUID(),
      );
    await expect(
      compare("HEAD", "refs/heads/review", "after"),
    ).resolves.toMatchObject({
      before: current,
      after: topic,
      commits: [{ id: topic, subject: "提案" }],
      next: null,
    });
    git("branch", "-f", "review", base);
    await expect(compare(current, topic, "before")).resolves.toMatchObject({
      before: current,
      after: topic,
      commits: [{ id: current, subject: "現在" }],
    });
    await expect(
      compare("HEAD", "refs/heads/review", "after"),
    ).resolves.toMatchObject({ after: base, commits: [] });
  });

  it("マージの第一親を比較元にし、浅い境界では親がローカルにないと返す", async () => {
    const root = await commit("元の料金", "100");
    git("switch", "-qc", "topic");
    const topic = await commit("トピックの料金", "200");
    git("switch", "-q", "main");
    await writeFile(join(repo, "memo.txt"), "main の控え\n");
    git("add", "memo.txt");
    git(...testGitIdentity, "commit", "-qm", "控えを追加");
    const main = git("rev-parse", "HEAD");
    git(
      ...testGitIdentity,
      "merge",
      "-q",
      "--no-ff",
      "topic",
      "-m",
      "料金を統合",
    );
    const merge = git("rev-parse", "HEAD");
    git("config", "diff.external", "/invalid-test-diff");
    git("config", "diff.fixture.textconv", "/invalid-test-textconv");
    const session = await service.api.create(repo, "統合結果");
    await writeFile(join(repo, "diff-order"), "rates.txt\n");
    git("config", "diff.orderFile", "diff-order");
    const history = await service.api.gitCommitHistory(
      session.id,
      "HEAD",
      null,
      crypto.randomUUID(),
    );
    expect(history.commits).toHaveLength(4);
    expect(history.commits[0].id).toBe(merge);
    expect(history.commits[3].id).toBe(root);
    expect(
      history.commits
        .slice(1, 3)
        .map(({ id }) => id)
        .sort(),
    ).toEqual([main, topic].sort());
    await expect(
      service.api.gitCommitHistoryChanges(
        session.id,
        merge,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({
      before: main,
      after: merge,
      root: false,
      files: [{ path: "rates.txt", status: "M" }],
    });

    await expect(
      service.api.gitLineAuthorChanges(
        session.id,
        merge,
        topic,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({
      before: topic,
      after: merge,
      files: [{ path: "memo.txt", status: "A" }],
    });
    await expect(
      service.api.gitLineAuthorChanges(
        session.id,
        merge,
        root,
        crypto.randomUUID(),
      ),
    ).rejects.toThrow("親コミット");

    const shallowRepo = join(directory, "shallow");
    git(
      "-c",
      "protocol.file.allow=always",
      "clone",
      "-q",
      "--depth=1",
      `file://${repo}`,
      shallowRepo,
    );
    const shallow = await service.api.create(shallowRepo, "浅い履歴");
    await expect(
      service.api.gitCommitHistory(
        shallow.id,
        "HEAD",
        null,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ shallow: true, commits: [{ id: merge }] });
    await expect(
      service.api.gitCommitHistoryChanges(
        shallow.id,
        merge,
        crypto.randomUUID(),
      ),
    ).resolves.toEqual({ kind: "missing-parent", parent: main });
  });

  it("部分クローンの不足オブジェクトを取得せず、ローカルにあるファイルだけを開く", async () => {
    git("config", "uploadpack.allowFilter", "true");
    git("config", "uploadpack.allowAnySHA1InWant", "true");
    const before = await commit("過去の料金", "100");
    const missing = git("rev-parse", "HEAD:rates.txt");
    await writeFile(join(repo, "new.txt"), "追加の確認事項\n");
    git("add", "new.txt");
    const after = await commit("現在の料金", "200");
    const partial = join(directory, "partial");
    git(
      "-c",
      "protocol.file.allow=always",
      "clone",
      "-q",
      "--filter=blob:none",
      `file://${repo}`,
      partial,
    );
    const session = await service.api.create(partial, "部分クローン");
    const missingObjects = () =>
      execFileSync(
        "git",
        ["rev-list", "--objects", "--missing=print", "HEAD"],
        {
          cwd: partial,
          encoding: "utf8",
        },
      );
    expect(missingObjects()).toContain("?" + missing);
    await expect(
      service.api.gitCommitHistory(
        session.id,
        "HEAD",
        "rates.txt",
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ commits: [{ id: after }, { id: before }] });
    await expect(
      service.api.gitCommitHistoryChanges(
        session.id,
        after,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ before, after });
    await expect(
      service.api.gitCommitHistoryFile(
        session.id,
        before,
        after,
        "rates.txt",
        "rates.txt",
        crypto.randomUUID(),
      ),
    ).rejects.toThrow(errorWithMessage(/Git|git/));
    await expect(
      service.api.gitCommitHistoryFile(
        session.id,
        before,
        after,
        null,
        "new.txt",
        crypto.randomUUID(),
      ),
    ).resolves.toEqual({ before: "", after: "追加の確認事項\n" });
    expect(missingObjects()).toContain("?" + missing);
  });
  it("複数回に分かれて届く長い件名の両端から検索し、次のコミットと区別する", async () => {
    const first = await commit("末尾の料金", "100");
    const subject = "先頭の料金" + "更新中💡".repeat(40_000) + "末尾の料金";
    execFileSync(
      "git",
      [...testGitIdentity, "commit", "--allow-empty", "-qF", "-"],
      { cwd: repo, input: subject + "\n" },
    );
    const tip = git("rev-parse", "HEAD");
    const session = await service.api.create(repo, "件名を照合");
    const search = (query: string) =>
      service.api.gitCommitHistorySearch(
        session.id,
        { tip, path: null, query, author: "" },
        null,
        crypto.randomUUID(),
      );
    const both = await search("先頭 末尾");
    expect(both.commits.map((entry) => entry.id)).toEqual([tip]);
    expect(both.commits[0].subject).toBe(subject);
    const last = await search("末尾");
    expect(last.commits.map((entry) => entry.id)).toEqual([tip, first]);
    expect(last.commits[1].subject).toBe("末尾の料金");
  });

  it.each([
    ["フィールドの途中で終了", "printf 'unfinished'"],
    ["コミット ID の直後で終了", "printf '{tip}\\0'"],
    ["全レコードを出力して異常終了", "exit 1"],
  ])("Git が%sした場合は検索結果を返さず、再検索できる", async (_, finish) => {
    const tip = await commit("元の件名", "100");
    const session = await service.api.create(repo, "検索を再試行");
    const search = () =>
      service.api.gitCommitHistorySearch(
        session.id,
        { tip, path: null, query: "件名", author: "" },
        null,
        crypto.randomUUID(),
      );
    const bin = join(directory, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh
if [ "$3" = log ] || { [ "$3" = --shallow-file ] && [ "$5" = log ]; }; then
  "$GROVE_TEST_REAL_GIT" "$@" || exit 1
  printf "ok" > "$GROVE_TEST_LOG_READY" || exit 1
  ${finish.replace("{tip}", tip)}
  exit 0
fi
exec "$GROVE_TEST_REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );
    vi.stubEnv(
      "GROVE_TEST_REAL_GIT",
      execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim(),
    );
    const marker = join(directory, "log-ready");
    vi.stubEnv("GROVE_TEST_LOG_READY", marker);
    vi.stubEnv("PATH", bin + ":" + process.env.PATH);
    try {
      const message =
        finish === "exit 1"
          ? /Git の履歴を読み込めません。/
          : /Git の履歴を読み取れません。/;
      await expect(search()).rejects.toThrow(errorWithMessage(message));
      expect(await readFile(marker, "utf8")).toBe("ok");
    } finally {
      vi.unstubAllEnvs();
    }
    await expect(search()).resolves.toMatchObject({
      commits: [{ id: tip, subject: "元の件名" }],
      next: null,
    });
  });
  it.each([
    ["直近の履歴", "同じセッションからの取り消し"],
    ["直近の履歴", "サービスの終了"],
    ["履歴全体の検索", "同じセッションからの取り消し"],
    ["履歴全体の検索", "サービスの終了"],
    ["コードの検索", "同じセッションからの取り消し"],
    ["コードの検索", "サービスの終了"],
  ])(
    "%sでは別セッションの取り消しを無視し、%sで Git プロセスを止める",
    async (view, operation) => {
      const tip = await commit("料金", "100");
      const session = await service.api.create(repo, "履歴を調査");
      const other = await service.api.create(repo, "別の作業");
      const bin = join(directory, "bin");
      const pidFile = join(directory, "history-git-pid");
      const realGit = execFileSync("sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).trim();
      await mkdir(bin);
      // rev-parse も Node 経由で起動すると、履歴の中断時に V8 の記録が途中で切れる。
      // 中断されなかった場合も Vitest の期限内に終了し、終了理由を検査できるようにする。
      const fallbackMs = 2000;
      await writeFile(
        join(bin, "git"),
        `#!/bin/sh
if [ "$3" = log ] || { [ "$3" = --shallow-file ] && [ "$5" = log ]; }; then
  # The disposable stand-in runs no Grove code and may be stopped mid-write.
  unset NODE_V8_COVERAGE
  exec "$GROVE_TEST_NODE" -e '
    const { writeFileSync } = require("node:fs");
    const pidFile = process.env.GROVE_TEST_LOG_PID;
    writeFileSync(pidFile, String(process.pid));
    setTimeout(() => writeFileSync(pidFile, "expired"), ${fallbackMs});
  '
fi
exec "$GROVE_TEST_REAL_GIT" "$@"
`,
      );
      await chmod(join(bin, "git"), 0o755);
      vi.stubEnv("GROVE_TEST_REAL_GIT", realGit);
      vi.stubEnv("GROVE_TEST_LOG_PID", pidFile);
      vi.stubEnv("GROVE_TEST_NODE", process.execPath);
      vi.stubEnv("PATH", bin + ":" + process.env.PATH);
      try {
        const request = crypto.randomUUID();
        const read =
          view !== "直近の履歴"
            ? service.api.gitCommitHistorySearch(
                session.id,
                {
                  tip,
                  path: null,
                  query: "料金",
                  author: "",
                  ...(view === "コードの検索" && {
                    code: { mode: "lines" as const, text: "100" },
                  }),
                },
                null,
                request,
              )
            : service.api.gitCommitHistory(session.id, "HEAD", null, request);
        const outcome = read.catch((error: unknown) => error);
        const pid = await vi.waitFor(async () => {
          const value = Number(await readFile(pidFile, "utf8"));
          expect(value).toBeGreaterThan(0);
          return value;
        });
        const abort = vi.spyOn(AbortController.prototype, "abort");
        try {
          service.api.gitCommitHistoryCancel(other.id, request);
          expect(abort).not.toHaveBeenCalled();
        } finally {
          abort.mockRestore();
        }
        expect(() => process.kill(pid, 0)).not.toThrow();
        if (operation === "サービスの終了") await service.shutdown();
        else service.api.gitCommitHistoryCancel(session.id, request);
        expect(await outcome).toMatchObject({ name: "AbortError" });
        expect(() => process.kill(pid, 0)).toThrow(errorWithMessage(/ESRCH/));
        expect(await readFile(pidFile, "utf8")).toBe(String(pid));
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
  it("行ごとの変更者は空ファイルと未対応の本文を区別し、最終改行のない行も扱う", async () => {
    await writeFile(join(repo, "empty.txt"), "");
    await writeFile(join(repo, "binary.txt"), Buffer.from([0]));
    await writeFile(join(repo, "old.txt"), "a\rb");
    await writeFile(join(repo, "rates.txt"), "a\nb");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "最初の版");
    const session = await service.api.create(repo, "行の種類");
    const page = (file: string, source: string, line: number) =>
      call(
        "gitLineAuthors",
        session.id,
        file,
        { tip: null, source, line },
        crypto.randomUUID(),
      );
    expect(await page("empty.txt", "edited", 1)).toEqual({ kind: "empty" });
    expect(await page("binary.txt", "edited", 1)).toEqual({
      kind: "unsupported",
    });
    expect(await page("old.txt", "a\nb", 2)).toEqual({ kind: "unsupported" });
    expect(await page("rates.txt", "a\nb", 2)).toMatchObject({
      kind: "authors",
      first: 1,
      total: 2,
      changed: false,
      rows: [{ text: "a" }, { text: "b" }],
    });
  });
  it("行ごとの変更者は固定した版から100行ずつ読み、編集で行がずれた場合は先頭を表示する", async () => {
    const content = Array.from(
      { length: 201 },
      (_, index) => "rate " + (index + 1),
    ).join("\n");
    const tip = await commit("料金表", content);
    const session = await service.api.create(repo, "料金の担当を調べる");
    const lookup = (
      line: number,
      source: string | null,
      revision: string | null = null,
      path = "rates.txt",
    ) =>
      call(
        "gitLineAuthors",
        session.id,
        path,
        { line, source, tip: revision },
        crypto.randomUUID(),
      );
    const initial = await lookup(
      159,
      content.replaceAll("\n", "\r\n") + "\r\n",
    );
    expect(initial).toMatchObject({
      kind: "authors",
      tip,
      first: 101,
      total: 201,
      changed: false,
    });
    expect(initial).toHaveProperty("rows.length", 100);
    expect(initial).toHaveProperty("rows.58", {
      text: "rate 159",
      origin: expect.objectContaining({
        kind: "commit",
        commit: tip,
        line: 159,
        path: "rates.txt",
      }),
    });
    expect(await lookup(159, "draft\n" + content + "\n")).toMatchObject({
      kind: "authors",
      first: 1,
      changed: true,
    });
    await writeFile(join(session.cwd, "rates.txt"), "edited\n");
    execFileSync("git", [...testGitIdentity, "commit", "-qam", "料金を変更"], {
      cwd: session.cwd,
    });
    expect(await lookup(201, null, tip)).toMatchObject({
      kind: "authors",
      first: 201,
      total: 201,
      changed: false,
      rows: [{ text: "rate 201", origin: { line: 201, commit: tip } }],
    });
    expect(await lookup(202, null, tip)).toEqual({ kind: "range" });
    expect(await lookup(1, null, tip, "missing.txt")).toEqual({
      kind: "missing",
    });
    expect(await lookup(1, "edited\n")).toMatchObject({
      kind: "authors",
      total: 1,
      rows: [{ text: "edited" }],
    });
    expect(() => lookup(0, null, tip)).toThrow(errorWithMessage("引数が不正"));
    expect(() => lookup(1, null)).toThrow(errorWithMessage("引数が不正"));
    expect(() => lookup(1, "draft", tip)).toThrow(
      errorWithMessage("引数が不正"),
    );
  });
  it("直近150件を返し、それ以前にたどれるコミットがあれば知らせる", async () => {
    const root = await commit("最初の料金", "100");
    const tree = git("rev-parse", "HEAD^{tree}");
    let head = root;
    for (let index = 1; index <= 150; index++)
      head = git(
        ...testGitIdentity,
        "commit-tree",
        tree,
        "-p",
        head,
        "-m",
        `料金の確認 ${index}`,
      );
    git("update-ref", "refs/heads/main", head, root);
    const session = await service.api.create(repo, "長い履歴の調査");
    const history = await service.api.gitCommitHistory(
      session.id,
      "HEAD",
      null,
      crypto.randomUUID(),
    );
    expect(history.limited).toBe(true);
    expect(history.commits).toHaveLength(150);
    expect(history.commits[0]).toMatchObject({
      id: head,
      subject: "料金の確認 150",
    });
    expect(history.commits[149].subject).toBe("料金の確認 1");
    await expect(
      service.api.gitCommitHistory(session.id, root, null, crypto.randomUUID()),
    ).resolves.toMatchObject({ limited: false, commits: [{ id: root }] });
    await expect(
      call(
        "gitCommitHistorySearch",
        session.id,
        { tip: history.tip, path: null, query: "最初の料金", author: "" },
        null,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ commits: [{ id: root }], next: null });
    const criteria = {
      tip: history.tip,
      path: null,
      query: "料金",
      author: "",
    };
    const first = await service.api.gitCommitHistorySearch(
      session.id,
      criteria,
      null,
      crypto.randomUUID(),
    );
    expect(first.commits).toEqual(history.commits);
    expect(first.next).not.toBeNull();
    git("update-ref", "refs/heads/main", root, head);
    await expect(
      call(
        "gitCommitHistorySearch",
        session.id,
        criteria,
        first.next,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ commits: [{ id: root }], next: null });
    await expect(
      service.api.gitCommitHistorySearch(
        session.id,
        { ...criteria, query: "" },
        first.next,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ changed: true, commits: [], next: null });

    const topic = git(
      ...testGitIdentity,
      "commit-tree",
      tree,
      "-p",
      root,
      "-m",
      "料金の別作業",
    );
    const merge = git(
      ...testGitIdentity,
      "commit-tree",
      tree,
      "-p",
      head,
      "-p",
      topic,
      "-m",
      "料金を統合",
    );
    const mergeCriteria = { ...criteria, tip: merge };
    const mergedFirst = await service.api.gitCommitHistorySearch(
      session.id,
      mergeCriteria,
      null,
      crypto.randomUUID(),
    );
    expect(mergedFirst.commits[0].id).toBe(merge);
    expect(mergedFirst.commits).toHaveLength(150);
    expect(mergedFirst.next).not.toBeNull();
    const mergedNext = await service.api.gitCommitHistorySearch(
      session.id,
      mergeCriteria,
      mergedFirst.next,
      crypto.randomUUID(),
    );
    expect(mergedNext.commits).toHaveLength(3);
    expect(mergedNext.next).toBeNull();
    expect(
      new Set(
        [...mergedFirst.commits, ...mergedNext.commits].map(({ id }) => id),
      ),
    ).toEqual(
      new Set([...history.commits.map(({ id }) => id), root, topic, merge]),
    );
  });

  it("浅いクローンを深くして境界より前のコミットだけが変わると、先頭からの検索を求める", async () => {
    await commit("最初の料金", "100");
    const firstTree = git("rev-parse", "HEAD^{tree}");
    await commit("別の料金", "200");
    const secondTree = git("rev-parse", "HEAD^{tree}");
    const prepared = await commit("統合結果の料金", "300");
    const mergedTree = git("rev-parse", "HEAD^{tree}");
    const commitTree = (
      tree: string,
      parents: string[],
      subject: string,
      day: number,
    ) => {
      const date = `2026-01-0${day}T00:00:00Z`;
      return execFileSync(
        "git",
        [
          ...testGitIdentity,
          "commit-tree",
          tree,
          ...parents.flatMap((parent) => ["-p", parent]),
          "-m",
          subject,
        ],
        {
          cwd: repo,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_AUTHOR_DATE: date,
            GIT_COMMITTER_DATE: date,
          },
        },
      ).trim();
    };
    const root = commitTree(firstTree, [], "初期料金", 1);
    const topicChange = commitTree(secondTree, [root], "別作業で料金を変更", 3);
    const shallowBoundary = commitTree(
      secondTree,
      [topicChange],
      "同じ料金",
      4,
    );
    git("branch", "topic", shallowBoundary);
    let main = root;
    for (let index = 1; index <= 151; index++)
      main = commitTree(
        index % 2 ? secondTree : firstTree,
        [main],
        `主作業で料金を変更 ${index}`,
        2,
      );
    const tip = commitTree(
      mergedTree,
      [main, shallowBoundary],
      "料金を統合",
      5,
    );
    git("update-ref", "refs/heads/main", tip, prepared);
    const shallowRepo = join(directory, "shallow-search");
    git(
      "-c",
      "protocol.file.allow=always",
      "clone",
      "-q",
      "--depth=1",
      "--branch=topic",
      `file://${repo}`,
      shallowRepo,
    );
    git(
      "-C",
      shallowRepo,
      "-c",
      "protocol.file.allow=always",
      "fetch",
      "-q",
      "origin",
      "refs/heads/main:refs/heads/main",
    );
    const session = await service.api.create(shallowRepo, "浅い履歴を検索");
    const criteria = { tip, path: "rates.txt", query: "", author: "" };
    const first = await service.api.gitCommitHistorySearch(
      session.id,
      criteria,
      null,
      crypto.randomUUID(),
    );
    expect(first.shallow).toBe(true);
    expect(first.commits).toHaveLength(150);
    expect(first.commits.slice(0, 2)).toMatchObject([
      { id: tip },
      { id: shallowBoundary },
    ]);
    expect(first.next).not.toBeNull();
    git(
      "-C",
      shallowRepo,
      "-c",
      "protocol.file.allow=always",
      "fetch",
      "-q",
      "--unshallow",
      "origin",
    );
    const reloaded = await service.api.gitCommitHistorySearch(
      session.id,
      criteria,
      null,
      crypto.randomUUID(),
    );
    expect(reloaded.shallow).toBe(false);
    expect(reloaded.commits[1].id).toBe(topicChange);
    expect(reloaded.commits.slice(2)).toEqual(first.commits.slice(2));
    expect(reloaded.next).toMatchObject({
      position: first.next?.position,
      boundary: first.next?.boundary,
    });
    await expect(
      service.api.gitCommitHistorySearch(
        session.id,
        criteria,
        first.next,
        crypto.randomUUID(),
      ),
    ).resolves.toMatchObject({ changed: true, commits: [], next: null });
    const nextPage = await service.api.gitCommitHistorySearch(
      session.id,
      criteria,
      reloaded.next,
      crypto.randomUUID(),
    );
    expect(nextPage.commits[0].id).toBe(reloaded.next?.boundary);
    expect(nextPage.commits.at(-1)?.id).toBe(root);
    expect(nextPage.next).toBeNull();
  });

  it("手動のコミット比較では指定したファイル順を使い、履歴の差分は Git の既定順で表示する", async () => {
    const before = await commit("最初の料金", "100");
    await writeFile(join(repo, "charges.txt"), "追加の料金\n");
    git("add", "charges.txt");
    const after = await commit("現在の料金", "200");
    const session = await service.api.create(repo, "料金の比較");
    await writeFile(
      join(session.cwd, "diff-order"),
      "rates.txt\ncharges.txt\n",
    );
    git("config", "diff.orderFile", "diff-order");

    const manual = await service.api.gitRevisionComparison(
      session.id,
      before,
      after,
    );
    expect(manual.files.map(({ path }) => path)).toEqual([
      "rates.txt",
      "charges.txt",
    ]);
    const history = await service.api.gitCommitHistoryChanges(
      session.id,
      after,
      crypto.randomUUID(),
    );
    expect(history).toMatchObject({
      kind: "comparison",
      files: [{ path: "charges.txt" }, { path: "rates.txt" }],
    });
  });
});
