import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it, vi, type TestContext } from "vitest";
import { dependencyTypeFiles } from "./dependencyTypeFiles.ts";

vi.mock("node:fs", async (actual) => {
  const fs = await actual<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync: vi.fn(fs.lstatSync),
    openSync: vi.fn(fs.openSync),
    readSync: vi.fn(fs.readSync),
  };
});

const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
afterEach(() => {
  vi.mocked(lstatSync).mockReset().mockImplementation(fs.lstatSync);
  vi.mocked(openSync).mockReset().mockImplementation(fs.openSync);
  vi.mocked(readSync).mockReset().mockImplementation(fs.readSync);
});

function scratch(context: TestContext) {
  const parent = realpathSync(
    mkdtempSync(join(tmpdir(), "grove-declaration-fs-")),
  );
  const root = join(parent, "worktree");
  mkdirSync(root);
  context.onTestFinished(() =>
    rmSync(parent, { recursive: true, force: true }),
  );
  return { parent, root };
}

it("宣言候補の下がディレクトリでなく、欠けたパスは読み取らない", (context) => {
  const { root } = scratch(context);
  const occupied = join(root, "widget");
  writeFileSync(occupied, "file");
  const files = dependencyTypeFiles(root);
  expect(files.fileExists(join(occupied, "index.d.ts"))).toBe(false);
  expect(files.readFile(join(root, "absent.d.ts"))).toBeUndefined();
  expect(files.readFile(root)).toBeUndefined();
  const missing = join(root, "missing");
  expect(files.canonicalPath(missing)).toBe(missing);
  expect(files.realpath(missing)).toBe(missing);
});

it("切れたリンクと循環するリンクをファイルなしとして扱わない", (context) => {
  const { root } = scratch(context);
  symlinkSync("absent.d.ts", join(root, "broken.d.ts"));
  symlinkSync("loop.d.ts", join(root, "loop.d.ts"));
  const files = dependencyTypeFiles(root);
  expect(() => files.fileExists(join(root, "broken.d.ts"))).toThrow(
    "unreadable",
  );
  expect(() => files.fileExists(join(root, "loop.d.ts"))).toThrow("unreadable");
});

it("リンクの途中で親へ戻るパスと、作業ツリーの別名をたどらない", (context) => {
  const { parent, root } = scratch(context);
  mkdirSync(join(root, "inside"));
  writeFileSync(join(root, "index.d.ts"), "declare const version: true;");
  symlinkSync("inside/../index.d.ts", join(root, "path.d.ts"));
  expect(() =>
    dependencyTypeFiles(root).readFile(join(root, "path.d.ts")),
  ).toThrow("scope");
  const alias = join(parent, "worktree-alias");
  symlinkSync("worktree", alias, "dir");
  expect(() =>
    dependencyTypeFiles(alias).readFile(join(alias, "index.d.ts")),
  ).toThrow("scope");
});

it("宣言名のソケットからデータを読み込まない", async (context) => {
  const { root } = scratch(context);
  const socket = join(root, "index.d.ts");
  const server = createServer();
  try {
    await new Promise<void>((ready, fail) => {
      server.once("error", fail);
      server.listen(socket, ready);
    });
    const files = dependencyTypeFiles(root);
    expect(() => files.fileExists(socket)).toThrow("unreadable");
    expect(() => files.readFile(socket)).toThrow("unreadable");
  } finally {
    if (server.listening)
      await new Promise<void>((done) => server.close(() => done()));
  }
});

it("探索候補数と複数ファイルの読み込み合計を制限する", (context) => {
  const { root } = scratch(context);
  const candidates = dependencyTypeFiles(root);
  for (let index = 0; index < 1_024; index++)
    expect(candidates.fileExists(join(root, `candidate-${index}.d.ts`))).toBe(
      false,
    );
  expect(() => candidates.fileExists(join(root, "last.d.ts"))).toThrow("limit");

  const files = dependencyTypeFiles(root);
  for (let index = 1; index <= 4; index++) {
    const file = join(root, `read-${index}.d.ts`);
    writeFileSync(file, "x".repeat(1024 * 1024));
    expect(files.readFile(file)?.length).toBe(1024 * 1024);
  }
  const last = join(root, "read-5.d.ts");
  writeFileSync(last, "x");
  expect(() => files.readFile(last)).toThrow("limit");
});

it("ファイルの確認後に入れ替えられた宣言を読まずに止める", (context) => {
  const { root } = scratch(context);
  const file = join(root, "index.d.ts");
  writeFileSync(file, "export declare const old: true;");
  vi.mocked(openSync).mockImplementation((path, flags, mode) => {
    if (basename(String(path)) === "index.d.ts") {
      renameSync(file, join(root, "old.d.ts"));
      writeFileSync(file, "export declare const new: true;");
    }
    return fs.openSync(path, flags, mode);
  });
  expect(() => dependencyTypeFiles(root).readFile(file)).toThrow("changed");
});

it("読み込み直前の切り詰めと読み込み直後の内容変更を検出する", (context) => {
  const { root } = scratch(context);
  const file = join(root, "index.d.ts");
  const original = "export declare const old: true;";
  writeFileSync(file, original);
  vi.mocked(readSync).mockImplementationOnce((...args) => {
    truncateSync(file, 0);
    return Reflect.apply(fs.readSync, undefined, args);
  });
  expect(() => dependencyTypeFiles(root).readFile(file)).toThrow("changed");
  writeFileSync(file, original);
  vi.mocked(readSync).mockImplementationOnce((...args) => {
    const bytesRead: number = Reflect.apply(fs.readSync, undefined, args);
    writeFileSync(file, "export declare const changed: true;");
    return bytesRead;
  });
  expect(() => dependencyTypeFiles(root).readFile(file)).toThrow("changed");
});

it.runIf(process.platform === "linux")(
  "対象の読み取り中に固定した作業ツリーと親ディレクトリーの移動を検出する",
  (context) => {
    const { parent, root } = scratch(context);
    const nested = join(root, "nested");
    mkdirSync(nested);
    const file = join(nested, "index.d.ts");
    writeFileSync(file, "export declare const old: true;");
    vi.mocked(openSync).mockImplementationOnce((path, flags, mode) => {
      const descriptor = fs.openSync(path, flags, mode);
      renameSync(root, join(parent, "moved"));
      mkdirSync(root);
      return descriptor;
    });
    expect(() => dependencyTypeFiles(root).readFile(file)).toThrow("changed");

    renameSync(root, join(parent, "empty"));
    renameSync(join(parent, "moved"), root);
    vi.mocked(openSync).mockImplementation((path, flags, mode) => {
      const descriptor = fs.openSync(path, flags, mode);
      if (basename(String(path)) === "nested")
        renameSync(nested, join(root, "relocated"));
      return descriptor;
    });
    expect(() => dependencyTypeFiles(root).readFile(file)).toThrow("changed");
  },
);

it("ディレクトリ固定を使わない環境でも、シンボリックリンクへの置き換えを拒否する", (context) => {
  const { parent, root } = scratch(context);
  const file = join(root, "index.d.ts");
  const outside = join(parent, "outside.d.ts");
  writeFileSync(file, "export declare const current: true;");
  writeFileSync(outside, "export declare const outside: true;");
  const previous = Object.getOwnPropertyDescriptor(process, "platform");
  if (!previous) throw new Error("platform の実行環境を確認できません");
  Object.defineProperty(process, "platform", { ...previous, value: "darwin" });
  try {
    const files = dependencyTypeFiles(root);
    expect(files.readFile(file)).toBe("export declare const current: true;");
    const second = dependencyTypeFiles(root);
    vi.mocked(lstatSync).mockImplementation((...args) => {
      const result = Reflect.apply(fs.lstatSync, undefined, args);
      if (args[0] === file) {
        renameSync(file, join(root, "former.d.ts"));
        symlinkSync(outside, file);
      }
      return result;
    });
    expect(() => second.readFile(file)).toThrow("changed");
  } finally {
    Object.defineProperty(process, "platform", previous);
  }
});

it("同じパスへ別の作業ツリーが置かれたら inode を確認して止める", (context) => {
  const { parent, root } = scratch(context);
  const file = join(root, "index.d.ts");
  writeFileSync(file, "export declare const before: true;");
  vi.mocked(openSync).mockImplementationOnce((path, flags, mode) => {
    renameSync(root, join(parent, "old"));
    mkdirSync(root);
    writeFileSync(file, "export declare const after: true;");
    return fs.openSync(path, flags, mode);
  });
  expect(() => dependencyTypeFiles(root).readFile(file)).toThrow("changed");
});

it("検査後にできたハードリンクから宣言の内容を読み取らない", (context) => {
  const { parent, root } = scratch(context);
  const file = join(root, "index.d.ts");
  writeFileSync(file, "export declare const current: true;");
  let inspected = false;
  vi.mocked(lstatSync).mockImplementation((...args) => {
    if (basename(String(args[0])) === "index.d.ts") {
      if (inspected) linkSync(file, join(parent, "shared.d.ts"));
      inspected = true;
    }
    return Reflect.apply(fs.lstatSync, undefined, args);
  });
  expect(() => dependencyTypeFiles(root).readFile(file)).toThrow("hardlink");
});

it("権限エラーを存在しない候補として扱わない", (context) => {
  const { root } = scratch(context);
  const file = join(root, "denied.d.ts");
  writeFileSync(file, "declare const value: true;");
  vi.mocked(lstatSync).mockImplementation((...args) => {
    if (basename(String(args[0])) === "denied.d.ts")
      throw Object.assign(new Error("読み取りを拒否"), { code: "EACCES" });
    return Reflect.apply(fs.lstatSync, undefined, args);
  });
  expect(() => dependencyTypeFiles(root).fileExists(file)).toThrowError(
    expect.objectContaining({ code: "EACCES" }),
  );
});
