import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it, vi, type TestContext } from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import * as diskUsage from "../src/platform/diskUsage.ts";
import { Service } from "../src/service.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function checkout(
  context: TestContext,
  initial: Record<string, string | Uint8Array>,
) {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "grove-workspace-api-")),
  );
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  const service = new Service(join(root, "sessions.db"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  for (const [path, content] of Object.entries(initial))
    writeFileSync(join(repo, path), content);
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "初期版");
  return {
    service,
    api: service.api,
    session: await service.api.create(repo, "確認"),
  };
}

it("Shift_JIS を指定すると作業ツリーの Windows-31J を読み取り専用で開く", async (context) => {
  const file = "manual.txt";
  const bytes = Uint8Array.of(0xfb, 0xfc, 0x93, 0x87, 0x0d, 0x0a);
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, { [file]: bytes });
  await expect(api.read(id, file)).rejects.toThrow(
    "not valid for encoding utf-8",
  );
  expect(await api.readWithEncoding(id, file, "shift_jis")).toBe("髙島\r\n");
  expect(readFileSync(join(cwd, file))).toEqual(Buffer.from(bytes));
});

it.for([
  ["LE", [0xff, 0xfe, 0xe5, 0x65, 0x2c, 0x67, 0x3d, 0xd8, 0x00, 0xde]],
  ["BE", [0xfe, 0xff, 0x65, 0xe5, 0x67, 0x2c, 0xd8, 0x3d, 0xde, 0x00]],
] as const)(
  "UTF-16 %s の BOM でバイト順を決めて補助平面の文字も表示する",
  async ([_order, input], context) => {
    const file = "manual.txt";
    const bytes = Uint8Array.from(input);
    const {
      api,
      session: { id, cwd },
    } = await checkout(context, { [file]: bytes });
    await expect(api.read(id, file)).rejects.toThrow(
      "バイナリファイルは表示できません",
    );
    expect(await api.readWithEncoding(id, file, "utf-16")).toBe("日本😀");
    expect(readFileSync(join(cwd, file))).toEqual(Buffer.from(bytes));
  },
);

it("UTF-16 の BOM がなければバイト順を推測しない", async (context) => {
  const file = "manual.txt";
  const {
    api,
    session: { id },
  } = await checkout(context, {
    [file]: Uint8Array.of(0x41, 0, 0x42, 0),
  });
  await expect(
    api.readWithEncoding(id, file, "utf-16"),
  ).resolves.toBeUndefined();
});

it.for([
  { encoding: "shift_jis", input: [0x41, 0x81] },
  { encoding: "utf-16", input: [0xfe, 0xff, 0x41] },
  { encoding: "utf-16", input: [0xff, 0xfe, 0x3d, 0xd8] },
] as const)(
  "壊れた $encoding のバイト列を置換文字で表示しない ($input)",
  async ({ encoding, input }, context) => {
    const file = "broken.txt";
    const {
      api,
      session: { id },
    } = await checkout(context, {
      [file]: Uint8Array.from(input),
    });
    await expect(
      api.readWithEncoding(id, file, encoding),
    ).resolves.toBeUndefined();
  },
);

it.for([
  { encoding: "shift_jis", input: [0x41, 0, 0x42] },
  { encoding: "utf-16", input: [0xff, 0xfe, 0x41, 0, 0, 0] },
  { encoding: "utf-16", input: [0xfe, 0xff, 0, 0x1b, 0, 0x41] },
] as const)(
  "バイト列が $encoding として正しくても本文にバイナリの制御文字があれば拒否する ($input)",
  async ({ encoding, input }, context) => {
    const file = "bytes.txt";
    const {
      api,
      session: { id },
    } = await checkout(context, {
      [file]: Uint8Array.from(input),
    });
    await expect(
      api.readWithEncoding(id, file, encoding),
    ).resolves.toBeUndefined();
  },
);

it("指定した文字コードで開く対象が消えたことを作業ツリーの読み取り結果で返す", async (context) => {
  const file = "removed.txt";
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, { [file]: Uint8Array.of(0x93, 0xfa) });
  rmSync(join(cwd, file));
  await expect(api.readWithEncoding(id, file, "shift_jis")).resolves.toEqual({
    kind: "missing",
  });
});

it("編集用の読み込みは UTF-8 の BOM を保持し、文字コードの失敗をファイルの拒否と区別する", async (context) => {
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, {
    "utf8.txt": "\uFEFF本文\r\n",
    "binary.txt": Uint8Array.of(0x41, 0, 0x42),
    "invalid.txt": Uint8Array.of(0x81),
  });
  expect(await api.readEditorText(id, "utf8.txt")).toBe("\uFEFF本文\r\n");
  expect(await api.readEditorText(id, "binary.txt")).toBeUndefined();
  expect(await api.readEditorText(id, "invalid.txt")).toBeUndefined();

  symlinkSync("utf8.txt", join(cwd, "link.txt"));
  const limit = 8 * 1024 * 1024;
  const oversized = join(cwd, "oversized.txt");
  writeFileSync(oversized, "");
  truncateSync(oversized, limit + 1);
  for (const read of [
    (path: string) => api.readEditorText(id, path),
    (path: string) => api.readWithEncoding(id, path, "shift_jis"),
  ]) {
    await expect(read("link.txt")).rejects.toThrow("リンク");
    await expect(read("oversized.txt")).rejects.toThrow("8 MiB");
    await expect(read("../outside.txt")).rejects.toThrow("相対パス");
    await expect(read("utf8.txt/child.txt")).rejects.toMatchObject({
      code: "ENOTDIR",
    });
  }
  expect(readFileSync(join(cwd, "utf8.txt"), "utf8")).toBe("\uFEFF本文\r\n");
});

it("未保存の import から依存の型宣言と導入版を確認できる", async (context) => {
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, {
    "source.mts": "export {};",
    "tsconfig.json": '{"compilerOptions":{"module":"nodenext"}}',
  });
  const dependency = join(cwd, "node_modules/widget");
  mkdirSync(dependency, { recursive: true });
  writeFileSync(
    join(dependency, "package.json"),
    JSON.stringify({
      name: "widget",
      version: "1.2.3",
      exports: { types: "./index.d.mts" },
    }),
  );
  const declaration = "export declare const widget: true;\n";
  writeFileSync(join(dependency, "index.d.mts"), declaration);
  const source = 'import { widget } from "widget";';
  const request = { source, offset: source.lastIndexOf("widget") + 2 };
  const selected = api.dependencyType(id, "source.mts", request);
  expect(await api.dependencyType(id, "source.mts", request)).toEqual({
    status: "busy",
  });
  expect(await selected).toEqual({
    status: "found",
    specifier: "widget",
    compilerVersion: "5.9.3",
    configPath: "tsconfig.json",
    mode: "import",
    declarationPath: "node_modules/widget/index.d.mts",
    provider: { name: "widget", version: "1.2.3" },
    content: declaration,
  });
});

it.for(["検索", "移動"] as const)(
  "作業ツリーの保存を待つ Webpack の %s をエディターの一括中断で取り消す",
  async (operation, context) => {
    const source = 'import "example";';
    const path = "main.js";
    const { service, api, session } = await checkout(context, {
      [path]: source,
      "webpack.config.cjs":
        'module.exports = { resolve: { alias: { example: "./target.js" } } };',
      "target.js": "export {};",
    });
    const request = {
      source,
      offset: 9,
      sourceVersion: fileTextVersion(source),
    };
    const search = () =>
      api.webpackImport(session.id, path, request, crypto.randomUUID());
    const match = await search();
    assert(match.status === "found");
    const hold = deferred<void>();
    const queuedSave = withWorktreeLock(session.cwd, () => hold.promise);
    try {
      const lookup =
        operation === "検索"
          ? search()
          : api.readWorktreeLocation({
              session: session.id,
              path: match.path,
              line: 1,
              version: match.version,
              sourceFile: { path, version: match.sourceVersion },
              webpackAlias: {
                requestId: crypto.randomUUID(),
                specifier: match.specifier,
                configPath: match.configPath,
                configVersion: match.configVersion,
              },
            });
      service.cancelEditorScans();
      hold.resolve();
      await expect(lookup).rejects.toMatchObject({ name: "AbortError" });
      expect(await search()).toEqual(match);
    } finally {
      hold.resolve();
      await queuedSave;
    }
  },
);

it("Webpack の設定や優先する移動先が変わったら検索時のファイルを開かない", async (context) => {
  const source = 'import "example";';
  const config =
    'module.exports = { resolve: { alias: { example: "./target" } } };';
  const content = "export {};";
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, {
    "main.js": source,
    "webpack.config.cjs": config,
    "target.js": content,
  });
  const location = {
    session: id,
    path: "target.js",
    line: 1,
    version: fileTextVersion(content),
    sourceFile: { path: "main.js", version: fileTextVersion(source) },
    webpackAlias: {
      requestId: crypto.randomUUID(),
      specifier: "example",
      configPath: "webpack.config.cjs",
      configVersion: fileTextVersion(config),
    },
  };
  expect(await api.readWorktreeLocation(location)).toEqual({ content });
  const changed = { webpackAliasChanged: true };
  const path = join(cwd, "webpack.config.cjs");
  writeFileSync(path, config + "\n");
  expect(await api.readWorktreeLocation(location)).toEqual(changed);
  writeFileSync(path, config);
  const renamed = join(cwd, "webpack.config.js");
  renameSync(path, renamed);
  expect(await api.readWorktreeLocation(location)).toEqual(changed);
  renameSync(renamed, path);
  expect(await api.readWorktreeLocation(location)).toEqual({ content });
  renameSync(path, join(cwd, "other.cjs"));
  expect(await api.readWorktreeLocation(location)).toEqual(changed);
  writeFileSync(path, config);
  expect(await api.readWorktreeLocation(location)).toEqual({ content });
  writeFileSync(join(cwd, "target"), content);
  expect(await api.readWorktreeLocation(location)).toEqual(changed);
});

it("定義へ移動する前に、設定と依存ソースの版、以前なかった候補を照合する", async (context) => {
  const source = "export const answer = 42;\n";
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, {
    "tsconfig.json": '{"include":["*.ts"]}',
    "source.ts": source,
    ".gitignore": "ignored.ts\n",
  });
  const config = await api.readSymbolConfig(id, "tsconfig.json");
  const symbol = await api.readSymbolSource(id, "source.ts");
  assert(config.status === "file");
  assert(symbol.status === "file");
  expect(symbol.content).toBe(source);
  const symbolConfigs = [{ path: "tsconfig.json", version: config.version }];
  const symbols = [{ path: "source.ts", version: symbol.version }];
  const symbolMissingSources = ["new.ts", "ignored.ts"];
  const location = {
    session: id,
    path: "source.ts",
    line: 1,
    column: 14,
    symbolConfigs,
  };
  expect(await api.readWorktreeLocation(location)).toEqual({ content: source });
  expect(
    await api.readWorktreeLocation({ ...location, line: 0 }),
  ).toBeUndefined();
  expect(
    await api.readWorktreeLocation({ ...location, column: 0 }),
  ).toBeUndefined();
  expect(
    await api.readWorktreeLocation({ ...location, column: source.length + 1 }),
  ).toBeUndefined();
  expect(await api.verifySymbolConfigs(id, symbolConfigs)).toBe(true);
  expect(
    await api.verifySymbolProject(
      id,
      symbolConfigs,
      symbols,
      symbolMissingSources,
    ),
  ).toEqual({
    current: true,
    added: [],
    removed: [],
  });
  writeFileSync(join(cwd, "ignored.ts"), "export {};");
  expect(
    await api.readWorktreeLocation({ ...location, symbolMissingSources }),
  ).toEqual({ content: source });
  writeFileSync(join(cwd, "new.ts"), "export {};");
  expect(
    await api.verifySymbolConfigs(id, symbolConfigs, symbolMissingSources),
  ).toBe(false);
  expect(
    await api.readWorktreeLocation({ ...location, symbolMissingSources }),
  ).toEqual({ symbolScopeChanged: true });
  rmSync(join(cwd, "source.ts"));
  expect(
    await api.verifySymbolProject(
      id,
      symbolConfigs,
      symbols,
      symbolMissingSources,
    ),
  ).toEqual({
    current: false,
    added: ["new.ts"],
    removed: ["source.ts"],
  });
  writeFileSync(join(cwd, "source.ts"), source);
  writeFileSync(join(cwd, "tsconfig.json"), '{"include":["src/*.ts"]}');
  expect(await api.verifySymbolConfigs(id, symbolConfigs, [])).toBe(false);
  expect(
    await api.readWorktreeLocation({ ...location, symbolMissingSources }),
  ).toEqual({ symbolConfigChanged: true });
});

it("チェックポイントで通常本文、変換設定、LFS、リンクを区別し、診断元は記録済みの版で開く", async (context) => {
  const text = "export const count = 1;\n";
  const pointer =
    "version https://git-lfs.github.com/spec/v1\noid sha256:" +
    "a".repeat(64) +
    "\nsize 4096\n";
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, {
    "source.ts": text,
    "pointer.ts": pointer,
  });
  symlinkSync("source.ts", join(cwd, "link.ts"));
  const { rev } = await api.inspect(id);
  const selection = { kind: "supplied" as const, revision: rev };
  writeFileSync(join(cwd, "source.ts"), "// 現在のディスク本文\n");
  expect(await api.checkpointFile(id, rev, "source.ts")).toMatchObject({
    text,
    blocked: undefined,
  });
  expect(await api.checkpointFile(id, rev, "pointer.ts")).toMatchObject({
    blocked: "lfs",
  });
  expect(await api.checkpointFile(id, rev, "link.ts")).toMatchObject({
    symlink: true,
  });
  expect(await api.sarifSource(id, "source.ts", selection)).toEqual({ text });
  expect(await api.sarifSource(id, "link.ts", selection)).toEqual({
    unavailable: "symlink",
  });
  expect(await api.sarifSource(id, "pointer.ts", selection)).toEqual({
    unavailable: "lfs",
  });
  expect(await api.sarifSource(id, "missing.ts", selection)).toEqual({
    unavailable: "missing",
  });
  expect(
    await api.sarifSource(id, "source.ts", {
      ...selection,
      revision: "b".repeat(40),
    }),
  ).toEqual({ unavailable: "revision" });
  writeFileSync(join(cwd, ".gitattributes"), "source.ts ident\n");
  expect(await api.checkpointFile(id, rev, "source.ts")).toMatchObject({
    text,
    blocked: "transformed",
  });
  expect(await api.checkCheckpointReplacement(id, rev, "source.ts")).toEqual({
    transformed: true,
    disk: "// 現在のディスク本文\n",
  });
  expect(await api.sarifSource(id, "source.ts", selection)).toEqual({ text });
});

it("画像はエディターの本文として開かず、拡張子と内容が一致する画像だけをプレビューする", async (context) => {
  const {
    api,
    session: { id, cwd },
  } = await checkout(context, {
    "wrong.png": "PNG ではない本文",
    "invalid.class": "Java クラスではない本文",
  });
  const onePixelPng =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgWMUAAAFYAKtetXYTAAAAAElFTkSuQmCC";
  writeFileSync(join(cwd, "preview.png"), Buffer.from(onePixelPng, "base64"));
  expect(await api.image(id, "preview.png")).toBe(
    "data:image/png;base64," + onePixelPng,
  );
  expect(
    await api.readWorktreeLocation({
      session: id,
      path: "preview.png",
      line: 1,
    }),
  ).toBeUndefined();
  await expect(api.image(id, "wrong.png")).rejects.toThrow(
    errorWithMessage("内容が一致しません"),
  );
  await expect(api.bytecode(id, "invalid.class")).rejects.toThrow(
    errorWithMessage("無効な Java"),
  );
});

it("変更の影響範囲は失敗後に再解析でき、最初のソースが追加された場合も両版を区別する", async (context) => {
  const {
    api,
    session: { id, cwd, base },
  } = await checkout(context, {
    "config.json": '{"mode":"preview"}',
  });
  writeFileSync(join(cwd, "config.json"), '{"mode":"live"}');
  writeFileSync(join(cwd, "app.ts"), 'import "./config.json";');
  const { rev } = await api.inspect(id);
  const invalid = api.impact(id, base, "a".repeat(40));
  await Promise.all([
    expect(invalid).rejects.toMatchObject({ code: 128 }),
    expect(api.impact(id, base, rev)).rejects.toThrow(
      errorWithMessage("解析中"),
    ),
  ]);
  const report = await api.impact(id, base, rev);
  expect(report.changed).toBe(2);
  expect(report.previous).toMatchObject({ parsed: 0, omitted: 0, results: [] });
  // app.ts も変更対象なので、別ファイルへの影響には数えない。
  expect(report.current).toMatchObject({
    parsed: 1,
    omitted: 0,
    unresolved: 0,
    results: [],
  });
  expect(report.cycles.introduced.total).toBe(0);
});

it("使用量の計測枠を超えた要求には再試行を案内し、容量が読めなかった作業先も状態を確認できる", async (context) => {
  const { api, session } = await checkout(context, {
    "tracked.txt": "元の本文\n",
  });
  const second = await api.create(session.repo, "並行する計測");
  const third = await api.create(session.repo, "待機する計測");
  const fourth = await api.create(session.repo, "別の待機する計測");
  const fifth = await api.create(session.repo, "上限後の計測");
  writeFileSync(join(session.cwd, "tracked.txt"), "保存済みの変更\n");
  const releaseFirstWave = deferred<void>();
  const diskRead = vi
    .spyOn(diskUsage, "diskUsageKiB")
    .mockImplementation(async (cwd) => {
      if (cwd === session.cwd || cwd === second.cwd)
        await releaseFirstWave.promise;
      if (cwd === session.cwd) throw Error("一時的に容量情報が読めない");
      return 64;
    });
  const firstRequest = api.worktreeUsage(session.id);
  const secondRequest = api.worktreeUsage(second.id);
  const queued = api.worktreeUsage(third.id);
  const fourthRequest = api.worktreeUsage(fourth.id);
  try {
    expect(api.worktreeUsage(third.id)).toBe(queued);
    await expect(api.worktreeUsage(fifth.id)).rejects.toThrow(
      errorWithMessage("しばらく待って"),
    );
    await vi.waitFor(() => expect(diskRead).toHaveBeenCalledTimes(2));
    expect(diskRead.mock.calls.map(([cwd]) => cwd).sort()).toEqual(
      [session.cwd, second.cwd].sort(),
    );
    releaseFirstWave.resolve();
    const [failedUsage, otherUsage] = await Promise.all([
      firstRequest,
      secondRequest,
    ]);
    expect(failedUsage).toMatchObject({
      usageKiB: null,
      dirty: true,
      untracked: false,
    });
    expect(otherUsage).toMatchObject({ usageKiB: 64, dirty: false });
    await Promise.all([queued, fourthRequest]);
    expect(await api.worktreeUsage(fifth.id)).toMatchObject({
      usageKiB: 64,
      dirty: false,
    });
  } finally {
    releaseFirstWave.resolve();
    await Promise.allSettled([
      firstRequest,
      secondRequest,
      queued,
      fourthRequest,
    ]);
    diskRead.mockRestore();
  }
});

it("バンドル比較で記録された改名前のパスだけを使い、別の版やパスを拒否する", async (context) => {
  const oldPath = "messages.properties";
  const path = "labels.properties";
  const unchanged = "subject=Invoice\nhelp=Open the latest invoice\n";
  const {
    api,
    session: { id, cwd, base },
  } = await checkout(context, {
    [oldPath]: unchanged + "greeting=Hello\n",
    "other.properties": "role=Administrator\n",
  });
  renameSync(join(cwd, oldPath), join(cwd, path));
  writeFileSync(join(cwd, path), unchanged + "greeting=Welcome\n");
  const { rev: target } = await api.inspect(id);
  writeFileSync(join(cwd, path), "greeting=After the checkpoint\n");
  const review = { base, target, oldPath };
  const actual = await api.resourceBundle(id, { path, review });
  expect(actual).toMatchObject({
    root: path,
    rows: expect.arrayContaining([
      {
        key: "greeting",
        base: expect.objectContaining({
          value: "Welcome",
          file: expect.objectContaining({ path, revision: target }),
        }),
        priorBase: expect.objectContaining({
          value: "Hello",
          file: expect.objectContaining({ path: oldPath, revision: base }),
        }),
        translationUnchanged: false,
        otherDuplicates: [],
        explicit: undefined,
        effective: undefined,
      },
    ]),
  });
  await expect(
    api.resourceBundle(id, {
      path,
      review: { ...review, oldPath: "other.properties" },
    }),
  ).rejects.toThrow(errorWithMessage("改名前"));
  await expect(
    api.resourceBundle(id, {
      path,
      review: { ...review, target: "a".repeat(40) },
    }),
  ).rejects.toThrow(errorWithMessage("チェックポイント"));
  expect(await api.resourceBundle(id, { path })).toMatchObject({
    rows: [
      expect.objectContaining({
        key: "greeting",
        base: expect.objectContaining({ value: "After the checkpoint" }),
      }),
    ],
  });
});

it("別セッションの型宣言は保存待ちの作業ツリーと混ざらず、先に読み取れる", async (context) => {
  const { api, session: first } = await checkout(context, {
    "source.mts": "export {};",
    "tsconfig.json": '{"compilerOptions":{"module":"nodenext"}}',
  });
  const second = await api.create(first.repo, "別の作業ツリー");
  function install(cwd: string, version: string) {
    const packageDirectory = join(cwd, "node_modules/widget");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(
      join(packageDirectory, "package.json"),
      JSON.stringify({ name: "widget", version, types: "index.d.ts" }),
    );
    writeFileSync(
      join(packageDirectory, "index.d.ts"),
      `export declare const version: "${version}";`,
    );
  }
  install(first.cwd, "1.0.0");
  install(second.cwd, "2.0.0");
  const request = { source: 'import "widget";', offset: 10 };
  const hold = deferred<void>();
  const queuedSave = withWorktreeLock(first.cwd, () => hold.promise);
  const firstLookup = api.dependencyType(first.id, "source.mts", request);
  try {
    expect(
      await api.dependencyType(second.id, "source.mts", request),
    ).toMatchObject({
      status: "found",
      provider: { name: "widget", version: "2.0.0" },
      content: 'export declare const version: "2.0.0";',
    });
    expect(await api.dependencyType(first.id, "source.mts", request)).toEqual({
      status: "busy",
    });
  } finally {
    hold.resolve();
    await queuedSave;
  }
  expect(await firstLookup).toMatchObject({
    status: "found",
    provider: { name: "widget", version: "1.0.0" },
    content: 'export declare const version: "1.0.0";',
  });
});

it("翻訳キーは保存済みの Java 参照と組にし、外部変更や削除後に古い定義を表示しない", async (context) => {
  const path = "labels.properties";
  const java = "Labels.java";
  const source =
    'class Labels { String title = java.util.ResourceBundle.getBundle("labels").getString("title"); }';
  const {
    api,
    session: { id, cwd, base },
  } = await checkout(context, {
    [java]: source,
    [path]: "title=Welcome\nother=Other\n",
  });
  const reference = {
    key: "title",
    sourceFile: { path: java, version: fileTextVersion(source) },
  };
  const request = { path, reference };
  await expect(api.resourceBundle(id, request)).resolves.toMatchObject({
    rows: [{ key: "title", base: { value: "Welcome" } }],
  });
  for (const choice of [{ root: path }, { review: { base, target: base } }])
    await expect(
      api.resourceBundle(id, { ...request, ...choice }),
    ).rejects.toThrow(errorWithMessage("保存済みの基準バンドル"));
  const changed = { issue: "source-changed", path: java };
  writeFileSync(join(cwd, java), source.replace('"title"', '"other"'));
  await expect(api.resourceBundle(id, request)).resolves.toEqual(changed);
  renameSync(join(cwd, java), join(cwd, "Moved.java"));
  await expect(api.resourceBundle(id, request)).resolves.toEqual(changed);
});
