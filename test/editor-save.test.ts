import assert from "node:assert/strict";
import {
  type FileHandle,
  chmod,
  lstat,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test, type TestContext, vi } from "vitest";
import { read, readExactBytes, write } from "../src/modules/git/files.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const initialContents = "original\n";
const editedContents = "revised\n";
async function documentFixture(context: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "grove-save-"));
  context.onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const name = "file.txt";
  const path = join(directory, name);
  await writeFile(path, initialContents, { mode: 0o600 });
  // Hook the real FileHandle rather than introducing a production fault API.
  // The test runner isolates each file and restores its mocks after each case.
  const initial = await open(path, "r");
  const prototype: FileHandle = Object.getPrototypeOf(initial);
  await initial.close();
  const save = () => write(directory, name, initialContents, editedContents);
  return { path, name, directory, prototype, save };
}

test("指定した上限を超えるテキストはファイル本文を読み込まずに拒否する", async (context) => {
  const { directory, name, path, prototype } = await documentFixture(context);
  const css = "/* 色 */";
  await writeFile(path, css);
  const readHandle = vi.spyOn(prototype, "read");
  await assert.rejects(read(directory, name, css.length), /読み込み上限/);
  assert.equal(readHandle.mock.calls.length, 0);
  assert.equal(await read(directory, name, Buffer.byteLength(css)), css);
  assert.equal(await read(directory, name), css);
});

function diskFull() {
  return Object.assign(new Error("No space left on device"), {
    code: "ENOSPC",
  });
}

test("書き込みの途中で空き容量が不足しても元ファイルが残り、再び保存できる", async (context) => {
  const { directory, path, name, prototype, save } =
    await documentFixture(context);
  vi.spyOn(prototype, "writeFile").mockImplementationOnce(async function (
    this: FileHandle,
  ) {
    await this.write("partial");
    throw diskFull();
  });
  await assert.rejects(save(), { code: "ENOSPC" });
  assert.equal(await readFile(path, "utf8"), initialContents);
  assert.deepEqual(await readdir(directory), [name]);
  await save();
  assert.equal(await readFile(path, "utf8"), editedContents);
});

test("UTF-8 に変換できない下書きは置換文字へ変えずに保存を拒否する", async (context) => {
  const { directory, path, name, save } = await documentFixture(context);
  await assert.rejects(
    write(directory, name, initialContents, "日本語\ud800"),
    /UTF-8/,
  );
  assert.equal(await readFile(path, "utf8"), initialContents);
  assert.deepEqual(await readdir(directory), [name]);
  await save();
  assert.equal(await readFile(path, "utf8"), editedContents);
});

test("確認したサイズより早くファイル末尾に達したら、欠けた本文を返さない", async (context) => {
  const { path } = await documentFixture(context);
  const handle = await open(path, "r");
  try {
    const size = Buffer.byteLength(initialContents);
    const incomplete = new Error("読込中に本文が欠けました。");
    await assert.rejects(
      readExactBytes(handle, size + 1, () => incomplete),
      incomplete,
    );
    assert.deepEqual(
      await readExactBytes(handle, size, () => incomplete),
      Buffer.from(initialContents),
    );
  } finally {
    await handle.close();
  }
});

test(
  "保存中に外部から変更されたファイル属性を黙って元に戻さない",
  {
    skip: process.platform === "win32",
  },
  async (context) => {
    const { directory, path, name, prototype, save } =
      await documentFixture(context);
    const sync = prototype.sync;
    vi.spyOn(prototype, "sync").mockImplementationOnce(async function (
      this: FileHandle,
    ) {
      await sync.call(this);
      await chmod(path, 0o700);
    });
    await assert.rejects(save(), /外部で変更/);
    assert.equal(await readFile(path, "utf8"), initialContents);
    assert.equal((await lstat(path)).mode & 0o777, 0o700);
    assert.deepEqual(await readdir(directory), [name]);
  },
);

test(
  "保存用の一時ファイルが差し替えられたら、そのファイルを反映も削除もしない",
  {
    skip: process.platform === "win32",
  },
  async (context) => {
    const { directory, path, name, prototype, save } =
      await documentFixture(context);
    const sync = prototype.sync;
    let replacement = "";
    vi.spyOn(prototype, "sync").mockImplementationOnce(async function (
      this: FileHandle,
    ) {
      await sync.call(this);
      const temporaryName = (await readdir(directory)).find(
        (entry) => entry !== name,
      );
      assert.ok(temporaryName);
      replacement = join(directory, temporaryName);
      await rename(replacement, join(directory, "moved"));
      await writeFile(replacement, "unrelated");
    });
    await assert.rejects(save(), /一時ファイル/);
    assert.equal(await readFile(path, "utf8"), initialContents);
    assert.equal(await readFile(replacement, "utf8"), "unrelated");
  },
);

test(
  "Linuxで置き換え後のディレクトリを同期できなければ永続化が不確実だと通知する",
  {
    skip: process.platform !== "linux",
  },
  async (context) => {
    const { directory, path, name, prototype, save } =
      await documentFixture(context);
    const sync = prototype.sync;
    vi.spyOn(prototype, "sync").mockImplementation(async function (
      this: FileHandle,
    ) {
      if ((await this.stat()).isDirectory()) {
        assert.equal(await readFile(path, "utf8"), editedContents);
        throw diskFull();
      }
      await sync.call(this);
    });
    await assert.rejects(save(), /書き込み.*永続化.*ENOSPC/);
    assert.equal(await readFile(path, "utf8"), editedContents);
    assert.deepEqual(await readdir(directory), [name]);
  },
);
