import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const REQUEST_ID = "bb5b80b9-eedd-46b7-a3af-1a742720f405";
const overlay = "deploy/overlays/review/kustomization.yaml";
const baseKustomization = "resources: [../../base]\n";
const deployment =
  "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 1\n";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function compareOverlay(
  check: (fixture: {
    scratch: string;
    cwd: string;
    compare: (override?: {
      base?: string;
      root?: string;
      overlay?: string;
    }) => Promise<unknown>;
  }) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-kustomize-test-"));
  const repo = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(":memory:", () => {});
  try {
    await mkdir(join(repo, "deploy/overlays/review"), { recursive: true });
    await mkdir(join(repo, "deploy/base"));
    await writeFile(
      join(repo, "deploy/base/kustomization.yaml"),
      "resources: [deployment.yaml]\n",
    );
    await writeFile(join(repo, "deploy/base/deployment.yaml"), deployment);
    await writeFile(join(repo, overlay), baseKustomization);
    git(repo, "init", "-qb", "main", "--template=");
    git(repo, "add", ".");
    git(repo, ...testGitIdentity, "commit", "-qm", "Base manifests");
    const baseline = git(repo, "rev-parse", "HEAD");
    const session = await service.api.create(repo, "overlay を比較");
    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "[]",
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    await check({
      scratch,
      cwd: session.cwd,
      compare: async (override = {}) =>
        dispatchDesktopRequest(handlers, "compareKustomize", [
          session.id,
          {
            base: baseline,
            root: "deploy",
            overlay: "overlays/review",
            ...override,
          },
          REQUEST_ID,
        ]),
    });
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
}

it.runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")(
  "比較元の Git と作業ツリーから同じ overlay を生成し、継承した Deployment の変更を示す",
  async () => {
    await compareOverlay(async ({ compare, cwd }) => {
      await writeFile(
        join(cwd, overlay),
        baseKustomization + "replicas:\n- name: web\n  count: 3\n",
      );
      expect(await compare()).toEqual({
        kind: "compared",
        changes: [
          {
            apiVersion: "apps/v1",
            kind: "Deployment",
            namespace: "",
            name: "web",
            status: "changed",
            fields: ["/spec/replicas"],
          },
        ],
      });
    });
  },
);

it.runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")(
  "既存 overlay の削除を比較結果に表示し、片方だけの生成失敗は削除に見せない",
  async () => {
    await compareOverlay(async ({ compare, cwd }) => {
      await unlink(join(cwd, overlay));
      expect(await compare()).toEqual({
        kind: "compared",
        changes: [
          {
            apiVersion: "apps/v1",
            kind: "Deployment",
            namespace: "",
            name: "web",
            status: "removed",
            fields: [],
          },
        ],
      });
      await writeFile(join(cwd, overlay), "resources: [missing.yml]\n");
      expect(await compare()).toEqual({ kind: "failed", side: "worktree" });
      expect(await compare({ base: "2".repeat(40) })).toEqual({
        kind: "input",
        side: "base",
      });
    });
  },
);

it.runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")(
  "選択した Kustomization を作業ツリー外へのリンクに置き換えると比較を中断する",
  async () => {
    await compareOverlay(async ({ compare, cwd, scratch }) => {
      const external = join(scratch, "outside.yaml");
      await writeFile(external, "resources: [../../base]\n");
      await unlink(join(cwd, overlay));
      await symlink(external, join(cwd, overlay));
      expect(await compare()).toEqual({ kind: "input", side: "worktree" });
    });
  },
);

it.runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")(
  "作業版が指定したループバックのマニフェストを取得できず、その対象の診断を返さない",
  async () => {
    await compareOverlay(async ({ compare, cwd }) => {
      let requests = 0;
      const server = createServer((_, response) => {
        requests++;
        response
          .writeHead(200, { "content-type": "text/yaml" })
          .end(deployment);
      });
      try {
        await new Promise<void>((resolve) =>
          server.listen(0, "127.0.0.1", resolve),
        );
        const address = server.address();
        if (!address || typeof address === "string")
          throw Error("No test listener");
        const url = `http://127.0.0.1:${address.port}/test-manifest.yaml`;
        await writeFile(join(cwd, overlay), `resources: [${url}]\n`);
        expect(await compare()).toEqual({ kind: "failed", side: "worktree" });
        expect(requests).toBe(0);
      } finally {
        server.close();
      }
    });
  },
);

it.runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")(
  "ステージ済みのリンクが Overlay の親を占める場合は、リソースの削除とみなさない",
  async () => {
    await compareOverlay(async ({ compare, cwd }) => {
      const original = join(cwd, "deploy/overlays");
      const replacement = join(cwd, "deploy/configurations");
      await rename(original, replacement);
      await symlink("configurations", original, "dir");
      git(cwd, "add", "-A");
      expect(await compare()).toEqual({ kind: "input", side: "worktree" });
      const nested = { root: "deploy/overlays/review", overlay: "." };
      expect(await compare(nested)).toEqual({
        kind: "input",
        side: "worktree",
      });

      git(
        cwd,
        ...testGitIdentity,
        "commit",
        "-qm",
        "Replace overlay root with a link",
      );
      const selected = git(cwd, "rev-parse", "HEAD");
      await unlink(original);
      await rename(replacement, original);
      expect(await compare({ base: selected })).toEqual({
        kind: "input",
        side: "base",
      });
      expect(await compare({ ...nested, base: selected })).toEqual({
        kind: "input",
        side: "base",
      });
    });
  },
);

it.runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")(
  "作業ツリーに新規追加した Overlay と比較元に同じパスがない場合はリソースを追加表示する",
  async () => {
    await compareOverlay(async ({ compare, cwd }) => {
      await mkdir(join(cwd, "deploy/overlays/new"));
      await writeFile(
        join(cwd, "deploy/overlays/new/Kustomization"),
        baseKustomization,
      );
      expect(
        await compare({ root: ".", overlay: "deploy/overlays/new" }),
      ).toEqual({
        kind: "compared",
        changes: [
          {
            apiVersion: "apps/v1",
            kind: "Deployment",
            namespace: "",
            name: "web",
            status: "added",
            fields: [],
          },
        ],
      });
      expect(
        await compare({ root: ".", overlay: "deploy/overlays/not-found" }),
      ).toEqual({ kind: "missing" });
    });
  },
);

it
  .runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")
  .each(["worktree", "base"] as const)(
  "Kustomization のパスが同名ディレクトリになった版を削除扱いしない (%s)",
  async (side) => {
    await compareOverlay(async ({ compare, cwd }) => {
      const path = join(cwd, overlay);
      await unlink(path);
      await mkdir(path);
      await writeFile(
        join(path, "README.md"),
        "A directory is not a Kustomization file.\n",
      );
      git(cwd, "add", "-A");
      let selected: string | undefined;
      if (side === "base") {
        git(
          cwd,
          ...testGitIdentity,
          "commit",
          "-qm",
          "Replace configuration with a directory",
        );
        selected = git(cwd, "rev-parse", "HEAD");
        await unlink(join(path, "README.md"));
        await rmdir(path);
        await writeFile(path, baseKustomization);
        git(cwd, "add", "-A");
      }
      const result = await compare(selected ? { base: selected } : {});
      expect(result).toEqual({ kind: "input", side });
    });
  },
);

it.runIf(process.env.GROVE_TEST_KUSTOMIZE === "1")(
  "インデックスにある通常ファイルを作業ツリーで Overlay のディレクトリに変えると追加を比較できる",
  async () => {
    await compareOverlay(async ({ compare, cwd }) => {
      const folder = join(cwd, "deploy/preproduction");
      await writeFile(folder, "Originally an ordinary file.\n");
      git(cwd, "add", "deploy/preproduction");
      await unlink(folder);
      await mkdir(folder);
      await writeFile(
        join(folder, "kustomization.yaml"),
        "resources: [../base]\n",
      );
      expect(await compare({ overlay: "preproduction" })).toEqual({
        kind: "compared",
        changes: [
          {
            apiVersion: "apps/v1",
            kind: "Deployment",
            namespace: "",
            name: "web",
            status: "added",
            fields: [],
          },
        ],
      });
    });
  },
);
