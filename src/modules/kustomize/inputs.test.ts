import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as worktreeFile from "../git/files.ts";
import * as worktreeDirectory from "../git/worktreeDirectory.ts";
import { testGitIdentity } from "../../../test/fixtures/gitIdentity.ts";
import {
  committedKustomizeFiles,
  hasKustomization,
  worktreeKustomizeFiles,
} from "./inputs.ts";

let cwd: string;
let base: string;
const kustomization = "resources: [resource.yaml]\n";
const project = "deploy";
const overlay = "test space";
const relative = `${overlay}/kustomization.yaml`;

function git(...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "grove-kustomize-inputs-"));
  await mkdir(join(cwd, project, overlay), { recursive: true });
  await writeFile(join(cwd, project, relative), kustomization);
  await writeFile(join(cwd, ".gitignore"), "*.private\n");
  git("init", "-qb", "main", "--template=");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial overlay");
  base = git("rev-parse", "HEAD");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(cwd, { recursive: true, force: true });
});

it.runIf(process.platform === "linux")(
  "共通の範囲から基準版と保存済みの作業版を取り出し、無視されたファイルは渡さない",
  async () => {
    const settings = { base, root: project, overlay };
    const signal = new AbortController().signal;
    await writeFile(join(cwd, project, relative), "resources: []\n");
    await writeFile(
      join(cwd, project, overlay, "added.yaml"),
      "kind: ConfigMap\n",
    );
    await writeFile(
      join(cwd, project, overlay, "ignored.private"),
      "test marker",
    );
    const previous = await committedKustomizeFiles(cwd, settings, signal);
    const current = await worktreeKustomizeFiles(cwd, settings, signal);
    expect(previous).toEqual([
      { path: relative, bytes: Buffer.from(kustomization) },
    ]);
    expect(current).toEqual([
      {
        path: `${overlay}/added.yaml`,
        bytes: Buffer.from("kind: ConfigMap\n"),
      },
      { path: relative, bytes: Buffer.from("resources: []\n") },
    ]);
    expect(hasKustomization(current, overlay)).toBe(true);
    expect(hasKustomization(current, ".")).toBe(false);
    expect(
      await committedKustomizeFiles(
        cwd,
        { ...settings, root: "missing" },
        signal,
      ),
    ).toEqual([]);
  },
);

it.runIf(process.platform === "linux")(
  "選んだ設定の Git オブジェクトがシンボリックリンクなら比較元は取得できない",
  async () => {
    const path = join(cwd, project, relative);
    await unlink(path);
    await symlink("elsewhere.yaml", path);
    git("add", "--", join(project, relative));
    git(
      ...testGitIdentity,
      "commit",
      "-qm",
      "Replace configuration with a link",
    );
    const revision = git("rev-parse", "HEAD");
    await expect(
      committedKustomizeFiles(
        cwd,
        { base: revision, root: project, overlay },
        new AbortController().signal,
      ),
    ).rejects.toThrow("The overlay configuration is not a regular file");
  },
);

it.runIf(process.platform === "linux")(
  "生成前に 8 MiB を超える作業ツリーの入力を拒否する",
  async () => {
    await writeFile(
      join(cwd, project, overlay, "oversized.yaml"),
      Buffer.alloc(8 * 1024 * 1024 + 1),
    );
    await expect(
      worktreeKustomizeFiles(
        cwd,
        { base, root: project, overlay },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Kustomize input exceeds the limit");
  },
);

it.runIf(process.platform === "linux")(
  "読み取った直後に設定ファイルが消えた場合は削除済みの版として比較しない",
  async () => {
    const originalRead = worktreeFile.readExactBytes;
    vi.spyOn(worktreeFile, "readExactBytes").mockImplementationOnce(
      async (...args) => {
        const bytes = await originalRead(...args);
        await unlink(join(cwd, project, relative));
        return bytes;
      },
    );
    await expect(
      worktreeKustomizeFiles(
        cwd,
        { base, root: project, overlay },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Kustomize input changed during capture");
  },
);

it.runIf(process.platform === "linux").each([false, true])(
  "外部変更が複数ファイルの読み取りに重なった場合に混在した版を返さない（先に読んだファイルを削除 %s）",
  async (deleted) => {
    const first = join(project, overlay, "a");
    const second = join(project, overlay, "b");
    await mkdir(join(cwd, first));
    await mkdir(join(cwd, second));
    const firstFile = join(cwd, first, "first.yaml");
    const secondFile = join(cwd, second, "second.yaml");
    await writeFile(firstFile, "first: old\n");
    await writeFile(secondFile, "second: old\n");
    const openDirectory = worktreeDirectory.withWorktreeDirectory;
    let saved = false;
    vi.spyOn(worktreeDirectory, "withWorktreeDirectory").mockImplementation(
      async (...args) => {
        const result = await openDirectory(...args);
        if (args[1] === first && !saved) {
          saved = true;
          if (deleted) await unlink(firstFile);
          else await writeFile(firstFile, "first: new\n");
          await writeFile(secondFile, "second: new\n");
        }
        return result;
      },
    );
    await expect(
      worktreeKustomizeFiles(
        cwd,
        { base, root: project, overlay },
        new AbortController().signal,
      ),
    ).rejects.toThrow("Kustomize input changed during capture");
  },
);

it.runIf(process.platform === "linux")(
  "サブモジュールの中は捕捉せず、サブモジュール自体を Overlay に指定すると失敗する",
  async () => {
    const nested = join(project, "nested");
    await mkdir(join(cwd, nested));
    await writeFile(join(cwd, nested, "kustomization.yaml"), "resources: []\n");
    git(
      "update-index",
      "--add",
      "--cacheinfo",
      "160000," + base + "," + nested,
    );
    const signal = new AbortController().signal;
    expect(
      await worktreeKustomizeFiles(
        cwd,
        { base, root: project, overlay },
        signal,
      ),
    ).toEqual([{ path: relative, bytes: Buffer.from(kustomization) }]);
    await expect(
      worktreeKustomizeFiles(
        cwd,
        { base, root: project, overlay: "nested" },
        signal,
      ),
    ).rejects.toThrow("The overlay uses a Git submodule");
  },
);
