import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, test, vi } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { installPrettierFixture } from "./fixtures/editorPrettier.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { waitForTermination } from "./fixtures/waitForTermination.ts";

const path = "src/例.js";
const saved = "\uFEFFconst saved = 1;\r\n";
const draft = `${saved}const draft = {key:  2};\r\n`;
const configName = "prettier.config.mjs";
const config =
  "console.log('ログはプレビューの本文ではない'); export default { semi: false, endOfLine: 'lf' };\n";

async function inWorktree(
  verify: (
    service: Service,
    session: { id: string; cwd: string },
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "grove-prettier-"));
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const repo = join(root, "repo");
  try {
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(join(repo, ".gitignore"), "/node_modules/\n");
    await writeFile(join(repo, path), saved);
    await writeFile(join(repo, configName), config);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const service = new Service(join(root, "sessions.sqlite"), () => {});
    try {
      const session = await service.api.create(repo, "編集中のファイル");
      await verify(service, session);
    } finally {
      await service.shutdown();
      service.store.db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

afterEach(() => vi.unstubAllEnvs());

async function prepare(service: Service, id: string) {
  const prepared = await service.api.preparePrettier(id, path);
  assert.ok("token" in prepared, JSON.stringify(prepared));
  return prepared;
}

async function holdWorktree(cwd: string) {
  const entered = deferred<void>();
  const release = deferred<void>();
  const lock = withWorktreeLock(cwd, async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  return async () => {
    release.resolve();
    await lock;
  };
}

async function installWaitingPrettierConfiguration(cwd: string) {
  const marker = join(cwd, "format-pid");
  const release = join(cwd, "release-format");
  await writeFile(
    join(cwd, configName),
    `import { existsSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
writeFileSync(${JSON.stringify(marker + ".tmp")}, String(process.pid));
renameSync(${JSON.stringify(marker + ".tmp")}, ${JSON.stringify(marker)});
const deadline = performance.now() + 5_000;
while (!existsSync(${JSON.stringify(release)})) {
  if (process.ppid !== ${process.pid} || performance.now() >= deadline) process.exit(1);
  await setTimeout(10);
}
export default { semi: true };`,
  );
  return {
    waitForStart: () =>
      vi.waitFor(
        async () => {
          const pid = Number(await readFile(marker, "utf8"));
          assert.ok(Number.isSafeInteger(pid) && pid > 1);
          return pid;
        },
        { timeout: 3_000 },
      ),
    release: () => writeFile(release, ""),
  };
}

test("作業ツリーの設定と未保存の本文で整形し、設定の出力や改行・BOM を混ぜない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "unavailable",
    });
    await installPrettierFixture(cwd);
    const prepared = await prepare(service, id);
    assert.deepEqual(prepared.configPaths, [join(cwd, configName)]);
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
    assert.deepEqual(
      await service.api.runPrettier(id, path, prepared.token, draft),
      {
        kind: "formatted",
        config: join(cwd, configName),
        text: "\uFEFFconst saved = 1\r\nconst draft = { key: 2 }\r\n",
      },
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
    assert.deepEqual(
      await service.api.runPrettier(id, path, prepared.token, draft),
      { kind: "changed" },
    );
  });
});

test("別の確認を準備している間に整形を開始すると、後続の確認とアーカイブを停止する", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const firstConfirmation = prepare(service, id);
    const nextConfirmation = service.api.preparePrettier(id, path);

    const { token } = await firstConfirmation;
    const result = service.api.runPrettier(id, path, token, draft);
    assert.throws(() => service.api.archive(id, true), /先に実行を停止/);
    assert.deepEqual(await nextConfirmation, { kind: "busy" });
    assert.deepEqual(await result, {
      kind: "formatted",
      config: join(cwd, configName),
      text: "\uFEFFconst saved = 1\r\nconst draft = { key: 2 }\r\n",
    });
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
    service.api.archive(id, true);
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "changed",
    });
  });
});

test("サービスに画面の再読み込みを通知すると、待機中の整形確認が失効する", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const releaseWorktree = await holdWorktree(cwd);
    const oldConfirmation = service.api.preparePrettier(id, path);
    try {
      service.cancelPrettierFormats();
    } finally {
      await releaseWorktree();
    }
    assert.deepEqual(await oldConfirmation, { kind: "changed" });
    const { token } = await prepare(service, id);
    assert.deepEqual(await service.api.runPrettier(id, path, token, draft), {
      kind: "formatted",
      config: join(cwd, configName),
      text: "\uFEFFconst saved = 1\r\nconst draft = { key: 2 }\r\n",
    });
  });
});

test("取り消した承認で整形せず、古い取り消し要求で新しい承認を消さない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const first = await prepare(service, id);
    service.api.cancelPrettier(id, first.token);
    assert.deepEqual(
      await service.api.runPrettier(id, path, first.token, draft),
      { kind: "changed" },
    );

    const next = await prepare(service, id);
    service.api.cancelPrettier(id, first.token);
    assert.deepEqual(
      await service.api.runPrettier(id, path, next.token, draft),
      {
        kind: "formatted",
        config: join(cwd, configName),
        text: "\uFEFFconst saved = 1\r\nconst draft = { key: 2 }\r\n",
      },
    );
  });
});

test("別ファイルの確認を始めると、ファイルが見つからない場合も前の承認が失効する", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const { token } = await prepare(service, id);
    assert.deepEqual(await service.api.preparePrettier(id, "src/削除済み.js"), {
      kind: "changed",
    });
    assert.deepEqual(await service.api.runPrettier(id, path, token, draft), {
      kind: "changed",
    });
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("Node.js の起動中は承認した整形を実行せず、停止後の新しい承認で実行する", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const node = await service.api.prepareNodeRun(id, path, {
      version: fileTextVersion(saved),
      mode: "run",
      args: [],
      breakpoints: [],
    });
    assert.equal(node.kind, "ready");
    const { token } = await prepare(service, id);

    const releaseWorktree = await holdWorktree(cwd);
    let pending: Promise<unknown[]>;
    try {
      const run = service.api.startNodeRun(id, node.token);
      assert.equal(run.kind, "started");
      pending = Promise.all([
        service.api.runPrettier(id, path, token, draft),
        service.api.preparePrettier(id, path),
      ]);
      void pending.catch(() => {});
      service.api.stopNodeRun(id, run.id);
    } finally {
      await releaseWorktree();
    }
    assert.deepEqual(await pending, [{ kind: "busy" }, { kind: "busy" }]);
    await vi.waitFor(() => {
      assert.equal(service.api.nodeRunState(id)?.phase, "finished");
    });
    assert.deepEqual(await service.api.runPrettier(id, path, token, draft), {
      kind: "changed",
    });
    const fresh = await prepare(service, id);
    assert.equal(
      (await service.api.runPrettier(id, path, fresh.token, draft)).kind,
      "formatted",
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("作業ツリーの処理を待つ整形が終了時にキャンセルされる", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const { token } = await prepare(service, id);
    const releaseWorktree = await holdWorktree(cwd);
    const result = service.api.runPrettier(id, path, token, draft);
    let stopped = false;
    const stopping = service.shutdown().finally(() => {
      stopped = true;
    });
    void stopping.catch(() => {});
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(stopped, false);
    } finally {
      await releaseWorktree();
      await stopping;
    }
    assert.deepEqual(await result, { kind: "cancelled" });
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "changed",
    });
    assert.deepEqual(await service.api.runPrettier(id, path, token, draft), {
      kind: "changed",
    });
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("改行を保持できない下書きや入力上限を超える下書きを拒否し、保存済み本文を保つ", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    for (const source of [
      "const a=1;\rconst b=2;\r",
      "const a=1;\r\nconst b=2;\n",
    ]) {
      const { token } = await prepare(service, id);
      assert.deepEqual(await service.api.runPrettier(id, path, token, source), {
        kind: "lineEndings",
      });
    }
    const { token } = await prepare(service, id);
    assert.deepEqual(
      await service.api.runPrettier(id, path, token, "あ".repeat(349_526)),
      { kind: "inputLimit" },
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("整形処理が結果を返さず終了するか出力上限を超える場合は、プレビューに本文を出さない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    for (const [configuration, kind] of [
      ["process.exit(0); export default {};\n", "failed"],
      [
        `process.stderr.write('x'.repeat(9 * 1024 * 1024)); ${waitForTermination} export default {};`,
        "outputLimit",
      ],
    ]) {
      await writeFile(join(cwd, configName), configuration);
      const { token } = await prepare(service, id);
      assert.deepEqual(await service.api.runPrettier(id, path, token, draft), {
        kind,
      });
    }
    await writeFile(join(cwd, configName), config);
    const { token } = await prepare(service, id);
    assert.equal(
      (await service.api.runPrettier(id, path, token, draft)).kind,
      "formatted",
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("無視対象のファイルは JavaScript の設定を実行せず、設定変更後の承認も再利用しない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const prepared = await prepare(service, id);
    await writeFile(
      join(cwd, configName),
      "throw Error('ignore が先に判定される');\n",
    );
    assert.deepEqual(
      await service.api.runPrettier(id, path, prepared.token, draft),
      { kind: "changed" },
    );
    await writeFile(join(cwd, ".prettierignore"), "src/**\n");
    const ignored = await prepare(service, id);
    assert.deepEqual(
      await service.api.runPrettier(id, path, ignored.token, draft),
      { kind: "ignored" },
    );
    await writeFile(join(cwd, ".prettierignore"), "");
    await writeFile(join(cwd, ".gitignore"), "/node_modules/\n/src/**\n");
    const ignoredByGit = await prepare(service, id);
    assert.deepEqual(
      await service.api.runPrettier(id, path, ignoredByGit.token, draft),
      { kind: "ignored" },
    );
    await writeFile(join(cwd, ".gitignore"), "/node_modules/\n");
    assert.deepEqual(
      await service.api.runPrettier(
        id,
        path,
        (await prepare(service, id)).token,
        draft,
      ),
      { kind: "configuration" },
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("実行中の Prettier を中止し、同じ作業ツリーで新しく実行できる", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const marker = join(cwd, "running");
    await writeFile(
      join(cwd, configName),
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "ready");
await new Promise((resolve) => setTimeout(resolve, 30000));
export default { semi: false };
`,
    );
    const prepared = await prepare(service, id);
    const result = service.api.runPrettier(id, path, prepared.token, draft);
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await lstat(marker).catch(() => undefined)) break;
      await pause(25);
    }
    assert.equal(await readFile(marker, "utf8"), "ready");
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "busy",
    });
    service.api.cancelPrettier(id, prepared.token);
    assert.deepEqual(await result, { kind: "cancelled" });
    await writeFile(join(cwd, configName), config);
    assert.equal(
      (
        await service.api.runPrettier(
          id,
          path,
          (await prepare(service, id)).token,
          draft,
        )
      ).kind,
      "formatted",
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("整形中に Grove を終了すると実プロセスと EditorConfig の一時コピーが片付く", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    await writeFile(
      join(cwd, ".editorconfig"),
      "root = true\n[*]\nindent_style = tab\n",
    );
    const scratch = join(cwd, "..", "scratch");
    await mkdir(scratch);
    vi.stubEnv("TMPDIR", scratch);
    vi.stubEnv("TEMP", scratch);
    const worker = await installWaitingPrettierConfiguration(cwd);
    const { token } = await prepare(service, id);
    const result = service.api.runPrettier(id, path, token, draft);
    void result.catch(() => {});
    const deadline = new AbortController();
    let pid: number | undefined;
    let stopping: Promise<void> | undefined;
    try {
      const workerPid = await worker.waitForStart();
      pid = workerPid;
      assert.equal(process.kill(workerPid, 0), true);
      assert.equal((await readdir(scratch)).length, 1);

      stopping = service.shutdown();
      await Promise.race([
        stopping,
        pause(1_000, undefined, { signal: deadline.signal }).then(() => {
          assert.fail("Grove の終了時に整形ワーカーが停止しませんでした。");
        }),
      ]);

      assert.throws(() => process.kill(workerPid, 0), { code: "ESRCH" });
      assert.deepEqual(await readdir(scratch), []);
      assert.deepEqual(await result, { kind: "cancelled" });
      assert.equal(await readFile(join(cwd, path), "utf8"), saved);
    } finally {
      deadline.abort();
      await worker.release();
      await Promise.allSettled([result, stopping]);
      if (pid !== undefined) {
        const workerPid = pid;
        assert.throws(() => process.kill(workerPid, 0), { code: "ESRCH" });
      }
    }
  });
});

test("複数の設定候補がある場合に、導入済み Prettier が選んだ設定で整形する", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const yaml = join(cwd, ".prettierrc.yaml");
    const yml = join(cwd, ".prettierrc.yml");
    await writeFile(yaml, "semi: false\n");
    await writeFile(yml, "semi: true\n");
    const prepared = await prepare(service, id);
    assert.deepEqual(
      new Set(prepared.configPaths),
      new Set([yaml, yml, join(cwd, configName)]),
    );
    const output = execFileSync(
      process.execPath,
      [
        join(cwd, "node_modules/prettier/bin/prettier.cjs"),
        "--find-config-path",
        path,
      ],
      { cwd, encoding: "utf8" },
    );
    const selected = resolve(cwd, output.trim());
    assert.ok(selected === yaml || selected === yml);
    const result = await service.api.runPrettier(
      id,
      path,
      prepared.token,
      draft,
    );
    assert.deepEqual(result, {
      kind: "formatted",
      config: selected,
      text:
        selected === yaml
          ? "\uFEFFconst saved = 1\r\nconst draft = { key: 2 }\r\n"
          : "\uFEFFconst saved = 1;\r\nconst draft = { key: 2 };\r\n",
    });
  });
});

test.each(["package.json", "node_modules/prettier/package.json"])(
  "%s のメタデータが読込上限を超える場合は確認画面へ進めない",
  async (manifest) => {
    await inWorktree(async (service, { id, cwd }) => {
      await installPrettierFixture(cwd);
      await writeFile(join(cwd, manifest), " ".repeat(1024 * 1024 + 1));
      assert.deepEqual(await service.api.preparePrettier(id, path), {
        kind: "metadataLimit",
      });
    });
  },
);

test("有効な Prettier 設定を書いた package.yaml だけが確認候補に加わる", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const manifest = join(cwd, "package.yaml");
    await writeFile(manifest, "name: example\n");
    assert.deepEqual((await prepare(service, id)).configPaths, [
      join(cwd, configName),
    ]);
    await writeFile(manifest, "prettier: [\n");
    const before = await prepare(service, id);
    assert.deepEqual(before.configPaths, [join(cwd, configName)]);
    assert.deepEqual(
      await service.api.runPrettier(id, path, before.token, draft),
      {
        kind: "formatted",
        config: join(cwd, configName),
        text: "\uFEFFconst saved = 1\r\nconst draft = { key: 2 }\r\n",
      },
    );

    await writeFile(manifest, "prettier:\n  semi: true\n");
    const after = await prepare(service, id);
    assert.ok(after.configPaths.includes(manifest));
    assert.deepEqual(
      await service.api.runPrettier(id, path, after.token, draft),
      {
        kind: "formatted",
        config: manifest,
        text: "\uFEFFconst saved = 1;\r\nconst draft = { key: 2 };\r\n",
      },
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

test("Prettier の設定へのリンクと複数の EditorConfig が読込上限を超える場合は確認を止める", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const linkedConfig = join(cwd, ".prettierrc.js");
    await symlink(configName, linkedConfig);
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "configuration",
    });
    await rm(linkedConfig);
    const editorConfig = "root = true\n#" + " ".repeat(512 * 1024);
    await writeFile(join(cwd, ".editorconfig"), editorConfig);
    await writeFile(join(cwd, "src", ".editorconfig"), editorConfig);
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "metadataLimit",
    });
  });
});

test("作業ツリーの node_modules 外に解決された Prettier は確認画面に出さない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const installed = join(cwd, "node_modules", "prettier");
    await rename(installed, join(cwd, "external-prettier"));
    await symlink("../external-prettier", installed, "dir");
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "unavailable",
    });
  });
});

test("Prettier の package.json がリンクになっている場合は実行を確認できない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const directory = join(cwd, "node_modules", "prettier");
    const manifest = join(directory, "package.json");
    await rename(manifest, join(directory, "package-original.json"));
    await symlink("package-original.json", manifest);

    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "unavailable",
    });
  });
});

test("Prettier の読み込み先がパッケージの外へ移った場合は実行を確認できない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const { entry } = await prepare(service, id);
    const moved = join(cwd, "prettier-entry.cjs");
    await rename(entry, moved);
    await symlink(moved, entry);

    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "unavailable",
    });
  });
});

test("設定検索の時点で設定を読み込む Prettier 3.1 を実行しない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const manifest = join(cwd, "node_modules", "prettier", "package.json");
    const metadata = JSON.parse(await readFile(manifest, "utf8"));
    await writeFile(
      manifest,
      JSON.stringify({ ...metadata, version: "3.1.0" }),
    );
    assert.deepEqual(await service.api.preparePrettier(id, path), {
      kind: "unsupportedVersion",
    });
  });
});

test("整形中に設定が差し替わった場合は旧設定の結果を返さない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const worker = await installWaitingPrettierConfiguration(cwd);
    const prepared = await prepare(service, id);
    const result = service.api.runPrettier(id, path, prepared.token, draft);
    void result.catch(() => {});
    try {
      await worker.waitForStart();
      await writeFile(join(cwd, configName), config);
    } finally {
      await worker.release();
    }
    assert.deepEqual(await result, { kind: "changed" });
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});

const editorConfigSource = "function answer(){\nreturn {value:42};\n}\n";

async function installEditorConfigFixture(cwd: string) {
  await installPrettierFixture(cwd);
  await writeFile(
    join(cwd, "..", ".editorconfig"),
    "root = true\n[*]\nindent_style = tab\n",
  );
  const marker = join(cwd, "config-loaded");
  await writeFile(
    join(cwd, configName),
    `import {writeFileSync} from "node:fs";
    writeFileSync(${JSON.stringify(marker)}, "loaded");
    export default {};`,
  );
  return marker;
}

test("作業ツリー外にある親の EditorConfig を整形に使わない", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installEditorConfigFixture(cwd);
    const target = await prepare(service, id);
    assert.deepEqual(
      await service.api.runPrettier(id, path, target.token, editorConfigSource),
      {
        kind: "formatted",
        config: join(cwd, configName),
        text: "function answer() {\n  return { value: 42 };\n}\n",
      },
    );
  });
});

test.each(["0", "tab", "3"])(
  "indent_size = %s の整形結果が導入した版の Prettier CLI と一致する",
  async (indentSize) => {
    await inWorktree(async (service, { id, cwd }) => {
      const marker = await installEditorConfigFixture(cwd);
      const binary = join(cwd, "node_modules/prettier/bin/prettier.cjs");
      const before = await prepare(service, id);
      await writeFile(
        join(cwd, ".editorconfig"),
        `root = true\n[*]\nindent_style = space\nindent_size = ${indentSize}\nmax_line_length = ${indentSize === "3" ? "off" : "0"}\n`,
      );
      assert.deepEqual(
        await service.api.runPrettier(
          id,
          path,
          before.token,
          editorConfigSource,
        ),
        { kind: "changed" },
      );
      await assert.rejects(lstat(marker), { code: "ENOENT" });
      const target = await prepare(service, id);
      const result = await service.api.runPrettier(
        id,
        path,
        target.token,
        editorConfigSource,
      );
      assert.equal(await readFile(marker, "utf8"), "loaded");
      const expected = execFileSync(
        process.execPath,
        [binary, "--stdin-filepath", path],
        {
          cwd,
          input: editorConfigSource,
          encoding: "utf8",
          timeout: 3_000,
          killSignal: "SIGKILL",
        },
      );
      assert.deepEqual(result, {
        kind: "formatted",
        config: join(cwd, configName),
        text: expected,
      });
    });
  },
);

test("同じ作業ツリーで EditorConfig を上書きすると再確認後の整形に新しい字下げを使う", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    const marker = await installEditorConfigFixture(cwd);
    const settings = join(cwd, ".editorconfig");
    await writeFile(settings, "root = true\n[*]\nindent_style = tab\n");
    const first = await prepare(service, id);
    assert.deepEqual(
      await service.api.runPrettier(id, path, first.token, editorConfigSource),
      {
        kind: "formatted",
        config: join(cwd, configName),
        text: "function answer() {\n\treturn { value: 42 };\n}\n",
      },
    );
    await rm(marker);
    const before = await prepare(service, id);
    await writeFile(
      settings,
      "root = true\n[*]\nindent_style = space\nindent_size = 4\n",
    );
    assert.deepEqual(
      await service.api.runPrettier(id, path, before.token, editorConfigSource),
      { kind: "changed" },
    );
    await assert.rejects(lstat(marker), { code: "ENOENT" });
    const after = await prepare(service, id);
    assert.deepEqual(
      await service.api.runPrettier(id, path, after.token, editorConfigSource),
      {
        kind: "formatted",
        config: join(cwd, configName),
        text: "function answer() {\n    return { value: 42 };\n}\n",
      },
    );
  });
});

test("実行確認の後に EditorConfig を削除すると再確認を求め、再確認後は整形できる", async () => {
  await inWorktree(async (service, { id, cwd }) => {
    await installPrettierFixture(cwd);
    const editorConfig = join(cwd, ".editorconfig");
    await writeFile(editorConfig, "root = true\n[*]\nindent_style = tab\n");
    const before = await prepare(service, id);
    await rm(editorConfig);

    const source = "function answer(){\nreturn 42\n}\n";
    assert.deepEqual(
      await service.api.runPrettier(id, path, before.token, source),
      { kind: "changed" },
    );
    const after = await prepare(service, id);
    assert.deepEqual(
      await service.api.runPrettier(id, path, after.token, source),
      {
        kind: "formatted",
        config: join(cwd, configName),
        text: "function answer() {\n  return 42\n}\n",
      },
    );
    assert.equal(await readFile(join(cwd, path), "utf8"), saved);
  });
});
