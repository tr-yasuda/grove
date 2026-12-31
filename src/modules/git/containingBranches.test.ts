import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished, test, vi } from "vitest";
import * as cli from "./cli.ts";
import { containingBranches } from "./containingBranches.ts";

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "grove-containing-branches-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const fixtureGitEnvironment = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
  ),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: devNull,
};

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: fixtureGitEnvironment,
  }).trim();
}

function initializeRepository(format: "sha1" | "sha256" = "sha1") {
  const repo = temporaryDirectory();
  git(repo, "init", "-qb", "main", "--template=", "--object-format=" + format);
  git(repo, "config", "user.name", "Grove Test");
  git(repo, "config", "user.email", "grove@example.invalid");
  return repo;
}

function commit(repo: string, message: string) {
  git(repo, "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

test("固定したコミットを含むローカルとリモート追跡のブランチを返す", async () => {
  const repo = initializeRepository();
  const root = commit(repo, "root");
  const tip = commit(repo, "tip");
  git(repo, "update-ref", "refs/remotes/origin/main", tip);

  await expect(
    containingBranches(repo, root, new AbortController().signal),
  ).resolves.toEqual({
    local: ["main"],
    remote: ["origin/main"],
    shallow: false,
  });
});

test("シンボリック参照を除き通常の追跡ブランチを残す", async () => {
  const repo = initializeRepository();
  const tip = commit(repo, "tip");
  git(repo, "update-ref", "refs/remotes/origin/main", tip);
  git(repo, "update-ref", "refs/remotes/backup/HEAD", tip);
  git(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/main");
  git(
    repo,
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/main",
  );
  git(
    repo,
    "symbolic-ref",
    "refs/remotes/origin/alias",
    "refs/remotes/origin/main",
  );

  await expect(
    containingBranches(repo, tip, new AbortController().signal),
  ).resolves.toEqual({
    local: ["main"],
    remote: ["backup/HEAD", "origin/main"],
    shallow: false,
  });
});

test("UTF-8 で読めない名前のバイトを保持し同名に見えるブランチと区別する", async () => {
  const repo = initializeRepository();
  const tip = commit(repo, "tip");
  git(repo, "update-ref", "refs/heads/topic-�", tip);
  const ref = Buffer.concat([
    Buffer.from(tip + " refs/heads/topic-"),
    Buffer.from([0xff, 0x0a]),
  ]);
  writeFileSync(join(repo, ".git/packed-refs"), ref);

  await expect(
    containingBranches(repo, tip, new AbortController().signal),
  ).resolves.toEqual({
    local: ["main", "topic-�", "topic-\\xff"],
    remote: [],
    shallow: false,
  });
});

test("SHA-256 リポジトリで40桁の名前や省略 ID を対象にしない", async () => {
  const repo = initializeRepository("sha256");
  const tip = commit(repo, "tip");
  const partial = tip.slice(0, 40);
  git(repo, "update-ref", "refs/heads/" + partial, tip);

  await expect(
    containingBranches(repo, partial, new AbortController().signal),
  ).rejects.toThrow("Git の完全なコミット ID を指定してください。");
  await expect(
    containingBranches(repo, tip, new AbortController().signal),
  ).resolves.toEqual({
    local: [partial, "main"].sort(),
    remote: [],
    shallow: false,
  });
});

test("マージの第二親からたどり同じ件名の別コミットと区別する", async () => {
  const repo = initializeRepository();
  const base = commit(repo, "base");
  writeFileSync(join(repo, "main.txt"), "main");
  git(repo, "add", "main.txt");
  const mainTip = commit(repo, "same subject");
  git(repo, "branch", "unmerged", mainTip);
  git(repo, "switch", "-qc", "feature", base);
  writeFileSync(join(repo, "feature.txt"), "feature");
  git(repo, "add", "feature.txt");
  const featureTip = commit(repo, "same subject");
  expect(featureTip).not.toBe(mainTip);
  git(repo, "switch", "-q", "main");
  git(
    repo,
    "merge",
    "-q",
    "--no-gpg-sign",
    "--no-ff",
    "-m",
    "merge",
    "feature",
  );
  git(
    repo,
    "update-ref",
    "refs/remotes/origin/main",
    git(repo, "rev-parse", "HEAD"),
  );
  git(repo, "update-ref", "refs/remotes/origin/unmerged", mainTip);
  git(repo, "update-ref", "refs/tags/feature-tag", featureTip);

  await expect(
    containingBranches(repo, featureTip, new AbortController().signal),
  ).resolves.toEqual({
    local: ["feature", "main"],
    remote: ["origin/main"],
    shallow: false,
  });

  git(repo, "branch", "-f", "feature", mainTip);
  await expect(
    containingBranches(repo, featureTip, new AbortController().signal),
  ).resolves.toEqual({
    local: ["main"],
    remote: ["origin/main"],
    shallow: false,
  });
});

test("タグがあってもブランチからたどれないコミットでは空の一覧を返す", async () => {
  const repo = initializeRepository();
  commit(repo, "base");
  git(repo, "switch", "-q", "--detach");
  const detached = commit(repo, "detached");
  git(repo, "update-ref", "refs/tags/only-tag", detached);

  await expect(
    containingBranches(repo, detached, new AbortController().signal),
  ).resolves.toEqual({
    local: [],
    remote: [],
    shallow: false,
  });
});

test("浅い境界で履歴を止め別の追跡ブランチからたどれる親は表示する", async () => {
  const source = initializeRepository();
  const parent = commit(source, "parent");
  git(source, "branch", "older", parent);
  const tip = commit(source, "tip");

  const clone = temporaryDirectory();
  git(clone, "clone", "-q", "--depth=1", pathToFileURL(source).href, ".");
  git(
    clone,
    "fetch",
    "-q",
    "--depth=1",
    "origin",
    "refs/heads/older:refs/remotes/origin/older",
  );

  await expect(
    containingBranches(clone, parent, new AbortController().signal),
  ).resolves.toEqual({
    local: [],
    remote: ["origin/older"],
    shallow: true,
  });
  await expect(
    containingBranches(clone, tip, new AbortController().signal),
  ).resolves.toEqual({
    local: ["main"],
    remote: ["origin/main"],
    shallow: true,
  });
});

test.each(["replace", "graft"] as const)(
  "%s が親を書き換えても保存された親から到達できるブランチを返す",
  async (override) => {
    const repo = initializeRepository();
    const parent = commit(repo, "parent");
    const tip = commit(repo, "tip");
    const other = git(
      repo,
      "commit-tree",
      git(repo, "rev-parse", "HEAD^{tree}"),
      "-m",
      "other",
    );
    git(repo, "update-ref", "refs/heads/other", other);
    if (override === "replace") {
      git(repo, "replace", "--graft", tip, other);
    } else {
      mkdirSync(join(repo, ".git/info"), { recursive: true });
      writeFileSync(join(repo, ".git/info/grafts"), tip + " " + other + "\n");
    }
    expect(
      git(
        repo,
        "-c",
        "advice.graftFileDeprecated=false",
        "branch",
        "--contains",
        other,
        "--format=%(refname:short)",
      ),
    ).toBe("main\nother");

    await expect(
      containingBranches(repo, parent, new AbortController().signal),
    ).resolves.toEqual({
      local: ["main"],
      remote: [],
      shallow: false,
    });
    await expect(
      containingBranches(repo, other, new AbortController().signal),
    ).resolves.toEqual({
      local: ["other"],
      remote: [],
      shallow: false,
    });
  },
);

test.each(["1".repeat(40), "invalid"])(
  "先端が欠けたブランチを検索結果から黙って取り除かない (%s)",
  async (tip) => {
    const repo = initializeRepository();
    const root = commit(repo, "root");
    writeFileSync(join(repo, ".git/refs/heads/damaged"), tip + "\n");
    await expect(
      containingBranches(repo, root, new AbortController().signal),
    ).rejects.toThrow("ブランチの先端をローカルで確認できません。");
  },
);

test("タグへの別名が唯一のブランチならその名前を残す", async () => {
  const repo = initializeRepository();
  const root = commit(repo, "root");
  git(repo, "tag", "release", root);
  git(repo, "switch", "--detach", "-q");
  git(repo, "branch", "-D", "main");
  git(repo, "symbolic-ref", "refs/heads/shipping", "refs/tags/release");
  git(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/shipping");
  await expect(
    containingBranches(repo, root, new AbortController().signal),
  ).resolves.toMatchObject({ local: ["shipping"] });
});

test("検索中に浅い履歴へ切り替わっても元の完全な履歴で照合する", async () => {
  const source = initializeRepository();
  const parent = commit(source, "parent");
  commit(source, "tip");
  const clone = temporaryDirectory();
  git(clone, "clone", "-q", pathToFileURL(source).href, ".");
  const read = cli.gitReadLocalText;
  const afterFirstRead = vi
    .spyOn(cli, "gitReadLocalText")
    .mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      git(clone, "fetch", "-q", "--depth=1", "origin");
      return result;
    });
  onTestFinished(() => afterFirstRead.mockRestore());
  await expect(
    containingBranches(clone, parent, new AbortController().signal),
  ).resolves.toEqual({
    local: ["main"],
    remote: ["origin/main"],
    shallow: false,
  });
});

test("検索結果が確定した後に履歴が深くなっても浅い時点の空結果と明示する", async () => {
  const source = initializeRepository();
  const parent = commit(source, "parent");
  commit(source, "tip");
  const clone = temporaryDirectory();
  git(clone, "clone", "-q", "--depth=1", pathToFileURL(source).href, ".");
  git(clone, "fetch", "-q", "--depth=1", "origin", parent);
  const read = cli.gitReadLocal;
  const duringRead = vi
    .spyOn(cli, "gitReadLocal")
    .mockImplementation(async (...args) => {
      const result = await read(...args);
      if (args[1].includes("for-each-ref"))
        git(clone, "fetch", "-q", "--unshallow", "origin");
      return result;
    });
  onTestFinished(() => duringRead.mockRestore());
  await expect(
    containingBranches(clone, parent, new AbortController().signal),
  ).resolves.toEqual({ local: [], remote: [], shallow: true });
  expect(git(clone, "rev-parse", "--is-shallow-repository")).toBe("false");
});
