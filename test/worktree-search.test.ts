import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function checkout({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-worktree-search-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  const service = new Service(join(root, "sessions.db"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "tracked.txt"), "元の版\n");
  writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "確認");
  return { api: service.api, session, root };
}

it("現在のテキスト版で一致した行だけを返し、リンクや無視されたファイルの本文は返さない", async (context) => {
  const { api, session, root } = await checkout(context);
  const { id, cwd } = session;
  const query = "明細.[4]";
  const content = "\uFEFF🚀 明細.[4]\r\n\r三 明細.[4]\n";
  const path = "売上 [Q4] $notes.txt";
  writeFileSync(join(cwd, path), content);
  writeFileSync(join(cwd, "tracked.txt"), "追記 明細.[4]\n");
  writeFileSync(join(cwd, "ignored.txt"), query);
  writeFileSync(join(cwd, "image.png"), query);
  writeFileSync(join(cwd, "binary"), query + "\0");
  const external = join(root, "outside.txt");
  writeFileSync(external, query);
  symlinkSync(external, join(cwd, "symlink.txt"));
  linkSync(external, join(cwd, "hardlink.txt"));

  const result = await api.searchText(id, query);
  expect(
    result.matches.map(({ path, line, column }) => [path, line, column]),
  ).toEqual(
    expect.arrayContaining([
      [path, 1, 4],
      [path, 3, 3],
      ["tracked.txt", 1, 4],
    ]),
  );
  expect(result.matches).toHaveLength(3);
  expect(result.omitted).toBe(2);
  const [first] = result.matches.filter((match) => match.path === path);
  const { session: owner, line, column, version } = first;
  const location = { session: owner, path, line, column, version };
  expect(await api.readWorktreeLocation(location)).toEqual({ content });
  writeFileSync(join(cwd, path), content + "\n追加");
  expect(await api.readWorktreeLocation(location)).toBeUndefined();
});

it("検索上限の先にある対象まで続けて調べられ、一覧の更新後は古い続き位置を使わない", async (context) => {
  const { api, session } = await checkout(context);
  for (let index = 0; index < 4100; index++)
    writeFileSync(
      join(session.cwd, `file-${String(index).padStart(4, "0")}.txt`),
      "",
    );
  writeFileSync(join(session.cwd, "last.txt"), "最後に読む一致");
  const first = await api.searchText(session.id, "最後に読む一致");
  expect(first.matches).toEqual([]);
  expect(first.limit).toBe("scan");
  expect(first.next).toBeDefined();
  const subsequent = await api.searchText(
    session.id,
    "最後に読む一致",
    first.next,
  );
  expect(subsequent.matches).toMatchObject([{ path: "last.txt", line: 1 }]);
  expect(subsequent.next).toBeUndefined();

  writeFileSync(join(session.cwd, "01-new.txt"), "");
  const changed = await api.searchText(
    session.id,
    "最後に読む一致",
    first.next,
  );
  expect(changed.changed).toBe(true);
});

it("同一ファイル内で101件目から続け、その本文が変わった場合は再検索できる", async (context) => {
  const { api, session } = await checkout(context);
  const path = join(session.cwd, "long.txt");
  writeFileSync(path, "一致する\n".repeat(109));
  const first = await api.searchText(session.id, "一致");
  expect(first.matches).toHaveLength(100);
  expect(first.limit).toBe("matches");
  expect(first.next).toBeDefined();
  const subsequent = await api.searchText(session.id, "一致", first.next);
  expect(subsequent.matches.map(({ line }) => line)).toEqual([
    101, 102, 103, 104, 105, 106, 107, 108, 109,
  ]);
  expect(subsequent.next).toBeUndefined();
  writeFileSync(path, "挿入した行\n" + "一致する\n".repeat(109));
  const changed = await api.searchText(session.id, "一致", first.next);
  expect(changed.changed).toBe(true);
});
