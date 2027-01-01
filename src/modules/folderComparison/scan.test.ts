import { symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import {
  chmod,
  link,
  symlink,
  truncate,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { scanFolders } from "./scan.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, opendir: vi.fn(actual.opendir) };
});

async function fixture(onTestFinished: (cleanup: () => Promise<void>) => void) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "grove-folders-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const left = join(root, "left");
  const right = join(root, "right");
  await Promise.all([mkdir(left), mkdir(right)]);
  return { root, left, right };
}

test("同じ相対パスの通常ファイルを名前とバイト内容で比較する", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  await Promise.all([
    writeFile(join(left, "左右.txt"), "old\n"),
    writeFile(join(right, "左右.txt"), "new\n"),
  ]);
  const { result } = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  expect(result.incomplete).toBe(false);
  expect(result.rows).toMatchObject([
    {
      path: "左右.txt",
      status: "different",
      left: { size: 4 },
      right: { size: 4 },
    },
  ]);
});

test("保存済みの階層を比較して片側のファイルと型の衝突を表示する", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  await Promise.all([
    mkdir(join(left, "src")),
    mkdir(join(right, "src")),
    mkdir(join(left, ".git")),
    mkdir(join(right, "型")),
  ]);
  await Promise.all([
    writeFile(join(left, "src", "左.txt"), "left"),
    writeFile(join(right, "src", "右.txt"), "right"),
    writeFile(join(left, ".git", "index"), "metadata"),
    writeFile(join(right, ".GIT"), "metadata"),
    writeFile(join(left, "型"), "file"),
  ]);
  const { result } = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  expect(result.rows).toMatchObject([
    { path: "src/右.txt", status: "right" },
    { path: "src/左.txt", status: "left" },
    { path: "型", status: "unavailable", reason: "type" },
  ]);
});

test("比較条件に応じてバイト、UTF-8本文、サイズ、更新日時を判定する", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  await Promise.all([
    writeFile(join(left, "本文"), "\uFEFF同じ\r\n"),
    writeFile(join(right, "本文"), "同じ\n"),
    writeFile(join(left, "設定"), "old"),
    writeFile(join(right, "設定"), "new"),
    writeFile(join(left, "画像"), Buffer.from([0, 0xff])),
    writeFile(join(right, "画像"), Buffer.from([0, 0xff])),
  ]);
  const mtime = new Date("2020-01-01T00:00:00Z");
  await Promise.all([
    utimes(join(left, "設定"), mtime, mtime),
    utimes(join(right, "設定"), mtime, mtime),
    utimes(join(left, "画像"), mtime, mtime),
    utimes(join(right, "画像"), mtime, new Date("2021-01-01T00:00:00Z")),
  ]);
  const signal = new AbortController().signal;
  const bytes = await scanFolders(left, right, "bytes", signal);
  expect(bytes.result.rows.map(({ path, status }) => [path, status])).toEqual([
    ["本文", "different"],
    ["画像", "same"],
    ["設定", "different"],
  ]);
  const text = await scanFolders(left, right, "text", signal);
  expect(text.result.rows).toMatchObject([
    { path: "本文", status: "same" },
    { path: "画像", status: "unavailable", reason: "encoding" },
    { path: "設定", status: "different" },
  ]);
  for (const [mode, binaryResult] of [
    ["size", "same"],
    ["modified", "different"],
  ] as const) {
    const comparison = await scanFolders(left, right, mode, signal);
    expect(
      comparison.result.rows.map(({ path, status }) => [path, status]),
    ).toEqual([
      ["本文", "different"],
      ["画像", binaryResult],
      ["設定", "same"],
    ]);
  }
});

test("一覧と同じ版の本文を返し、片側の出現と親フォルダーの入れ替えを検出する", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  await mkdir(join(left, "nested"));
  await writeFile(join(left, "nested", "内容.txt"), "\uFEFF元の本文\r\n");
  const signal = new AbortController().signal;
  const comparison = await scanFolders(left, right, "bytes", signal);
  expect(comparison.result.rows).toMatchObject([
    { path: "nested/内容.txt", status: "left" },
  ]);
  const row = comparison.result.rows[0]!;
  await expect(comparison.read(row.id)).resolves.toEqual({
    status: "ready",
    left: "\uFEFF元の本文\r\n",
    right: "",
  });
  await mkdir(join(right, "nested"));
  await writeFile(join(right, "nested", "内容.txt"), "追加された本文");
  await expect(comparison.read(row.id)).resolves.toEqual({ status: "changed" });
  const refreshed = await scanFolders(left, right, "bytes", signal);
  const refreshedRow = refreshed.result.rows[0]!;
  await rename(join(left, "nested"), join(left, "moved"));
  await mkdir(join(left, "nested"));
  await writeFile(join(left, "nested", "内容.txt"), "別のフォルダーの本文");
  await expect(refreshed.read(refreshedRow.id)).resolves.toEqual({
    status: "changed",
  });
  await expect(refreshed.read(1000)).resolves.toEqual({
    status: "unavailable",
  });
});

test.skipIf(process.platform !== "linux")(
  "リンク、FIFO、UTF-8でない名前を本文の読み取り対象にしない",
  async ({ onTestFinished }) => {
    const { root, left, right } = await fixture(onTestFinished);
    const outside = join(root, "outside");
    await mkdir(outside);
    const sentinel = join(outside, "秘密");
    await writeFile(sentinel, "外側の本文");
    await Promise.all([
      link(sentinel, join(left, "hard")),
      symlink(outside, join(left, "dirlink")),
      writeFile(
        Buffer.concat([Buffer.from(left + "/"), Buffer.from([0xfe])]),
        "",
      ),
      writeFile(
        Buffer.concat([Buffer.from(left + "/"), Buffer.from([0xff])]),
        "",
      ),
      writeFile(join(left, "�"), "UTF-8の通常の名前"),
    ]);
    execFileSync("mkfifo", [join(left, "fifo")]);
    const { result, read } = await scanFolders(
      left,
      right,
      "bytes",
      new AbortController().signal,
    );
    expect(result.incomplete).toBe(true);
    expect(
      result.rows.map(({ path, status, reason }) => [path, status, reason]),
    ).toEqual([
      ["\\xfe", "unavailable", "nameEncoding"],
      ["\\xff", "unavailable", "nameEncoding"],
      ["dirlink", "unavailable", "unsupported"],
      ["fifo", "unavailable", "unsupported"],
      ["hard", "unavailable", "unsupported"],
      ["�", "left", undefined],
    ]);
    await expect(read(result.rows[2]!.id)).resolves.toEqual({
      status: "unavailable",
    });
    await expect(read(result.rows[5]!.id)).resolves.toMatchObject({
      status: "ready",
      left: "UTF-8の通常の名前",
    });
  },
);

test.skipIf(process.getuid?.() === 0)(
  "片側の親を読めないとき反対側のファイルを片側のみと判定しない",
  async ({ onTestFinished }) => {
    const { left, right } = await fixture(onTestFinished);
    await Promise.all([
      mkdir(join(left, "nested")),
      mkdir(join(right, "nested")),
    ]);
    await writeFile(join(right, "nested", "file"), "右側");
    await chmod(join(left, "nested"), 0);
    try {
      const { result } = await scanFolders(
        left,
        right,
        "bytes",
        new AbortController().signal,
      );
      expect(result.incomplete).toBe(true);
      expect(result.rows).toMatchObject([
        { path: "nested", status: "unavailable", reason: "unreadable" },
        { path: "nested/file", status: "unavailable", reason: "unreadable" },
      ]);
    } finally {
      await chmod(join(left, "nested"), 0o700);
    }
  },
);

test("上限を超える通常ファイルの本文を読み込まず未完了を表示する", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  const leftFile = join(left, "large");
  const rightFile = join(right, "large");
  await Promise.all([writeFile(leftFile, ""), writeFile(rightFile, "")]);
  await Promise.all([
    truncate(leftFile, 8 * 1024 * 1024 + 1),
    truncate(rightFile, 8 * 1024 * 1024 + 1),
  ]);
  const { result, read } = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  expect(result.incomplete).toBe(true);
  expect(result.rows).toMatchObject([
    { path: "large", status: "unavailable", reason: "limit" },
  ]);
  await expect(read(result.rows[0]!.id)).resolves.toEqual({ status: "large" });
});

test("走査中にフォルダーの項目が増えた場合は一覧の完全性を主張しない", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  await Promise.all([
    writeFile(join(left, "before"), "同じ"),
    writeFile(join(right, "before"), "同じ"),
  ]);
  const originalOpen = (await vi.importActual<typeof fs>("node:fs/promises"))
    .opendir;
  const openDuringMutation = vi
    .mocked(fs.opendir)
    .mockImplementationOnce(async (path, options) => {
      const directory = await originalOpen(path, options);
      await writeFile(join(left, "created"), "走査開始後");
      return directory;
    });
  try {
    const { result } = await scanFolders(
      left,
      right,
      "size",
      new AbortController().signal,
    );
    expect(openDuringMutation).toHaveBeenCalled();
    expect(result.incomplete).toBe(true);
    expect(result.rows).toContainEqual(
      expect.objectContaining({
        path: ".",
        status: "unavailable",
        reason: "changed",
      }),
    );
  } finally {
    openDuringMutation.mockClear();
  }
});

test.skipIf(process.platform !== "linux")(
  "有効なバックスラッシュと制御文字を不正名の表示から区別する",
  async ({ onTestFinished }) => {
    const { left, right } = await fixture(onTestFinished);
    await Promise.all([
      writeFile(
        Buffer.concat([Buffer.from(left + "/"), Buffer.from([0x80])]),
        "",
      ),
      writeFile(join(left, "\\x80"), "通常ファイル"),
      writeFile(join(left, "行\n区切り"), "改行のある名前"),
    ]);
    const { result, read } = await scanFolders(
      left,
      right,
      "bytes",
      new AbortController().signal,
    );
    expect(result.rows).toMatchObject([
      { path: "\\x80", status: "unavailable", reason: "nameEncoding" },
      { path: "\\\\x80", status: "left" },
      { path: "行\\n区切り", status: "left" },
    ]);
    await expect(read(result.rows[2]!.id)).resolves.toMatchObject({
      status: "ready",
      left: "改行のある名前",
    });
  },
);

test("本文の上限を超えてもバイト列の長さの差を確認できる", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  const leftFile = join(left, "large");
  const rightFile = join(right, "large");
  await Promise.all([writeFile(leftFile, ""), writeFile(rightFile, "")]);
  await Promise.all([
    truncate(leftFile, 8 * 1024 * 1024 + 1),
    truncate(rightFile, 8 * 1024 * 1024 + 2),
  ]);
  const { result, read } = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  expect(result.incomplete).toBe(false);
  expect(result.rows).toMatchObject([{ path: "large", status: "different" }]);
  await expect(read(result.rows[0]!.id)).resolves.toEqual({ status: "large" });
});

test.for([
  { limit: "件数", entries: 4096, prefix: "", remainder: 0 },
  { limit: "パス総量", entries: 2148, prefix: "a".repeat(240), remainder: 176 },
])(
  "走査の上限（$limit）ちょうどを受理し、1超えると未確認のファイルを片側のみと判定しない",
  async ({ entries, prefix, remainder }, { onTestFinished }) => {
    const { left, right } = await fixture(onTestFinished);
    function entry(index: number) {
      return join(left, prefix + index.toString().padStart(4, "0"));
    }
    await writeFile(entry(0), "");
    await writeFile(entry(1), "");
    for (let index = 2; index < entries; index++)
      symlinkSync("missing", entry(index));
    // 244 バイト × 2,148 件と残りの 176 バイトで 512 KiB になる。
    if (remainder) symlinkSync("missing", join(left, "z".repeat(remainder)));
    await writeFile(join(right, "unmatched"), "右側のファイル");
    const accepted = entries + (remainder ? 1 : 0);
    const scan = () =>
      scanFolders(left, right, "size", new AbortController().signal);
    const full = await scan();
    expect(full.result.rows.some((row) => row.reason === "limit")).toBe(false);
    expect(full.result.rows).toHaveLength(accepted + 1);
    expect(full.result.rows).toContainEqual(
      expect.objectContaining({ path: "unmatched", status: "right" }),
    );
    symlinkSync("missing", join(left, "x"));
    const { result } = await scan();
    expect(result.incomplete).toBe(true);
    expect(result.rows).toHaveLength(accepted + 1);
    expect(result.rows).toContainEqual(
      expect.objectContaining({
        path: "unmatched",
        status: "unavailable",
        reason: "limit",
      }),
    );
  },
);

test("比較の取り消しを伝えて結果を返さない", async ({ onTestFinished }) => {
  const { left, right } = await fixture(onTestFinished);
  const controller = new AbortController();
  controller.abort();
  await expect(
    scanFolders(left, right, "bytes", controller.signal),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
});

test("一覧の取得後に削除されたファイルの代わりに空の本文を表示しない", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  const path = join(right, "a\r\t.txt");
  await writeFile(path, "text");
  const snapshot = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  const [row] = snapshot.result.rows;
  expect(row.path).toBe("a\\r\\t.txt");
  expect(await snapshot.read(row.id)).toEqual({
    status: "ready",
    left: "",
    right: "text",
  });
  await rm(path);
  expect(await snapshot.read(row.id)).toEqual({ status: "changed" });
});
test("合計64 MiB の読取上限に達した後のファイルを同一扱いしない", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  for (const root of [left, right]) {
    for (const name of ["a", "b", "c", "d", "e"]) {
      const path = join(root, name);
      await writeFile(path, "x");
      if (name !== "e") await truncate(path, 8 * 1024 * 1024);
    }
  }
  const { result } = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  expect(result.incomplete).toBe(true);
  expect(result.rows.map((row) => row.status)).toEqual([
    "same",
    "same",
    "same",
    "same",
    "unavailable",
  ]);
  expect(result.rows[4]).toMatchObject({ path: "e", reason: "limit" });
});
test("右の列挙中に変更された左のファイルをサイズ一致や左のみと判定しない", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  await writeFile(join(left, "same"), "A");
  await writeFile(join(left, "only"), "A");
  await writeFile(join(right, "same"), "B");
  const { opendir } = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.opendir)
    .mockImplementationOnce(opendir)
    .mockImplementationOnce(async (path, options) => {
      await writeFile(join(left, "same"), "changed");
      await rm(join(left, "only"));
      return opendir(path, options);
    });
  const { result } = await scanFolders(
    left,
    right,
    "size",
    new AbortController().signal,
  );
  expect(result.rows).toMatchObject([
    { path: "only", status: "unavailable", reason: "changed" },
    { path: "same", status: "unavailable", reason: "changed" },
  ]);
  expect(result.incomplete).toBe(true);
});
test("左の列挙後に新しい項目が増えた場合は全件一致を示さない", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  const { opendir } = await vi.importActual<typeof fs>("node:fs/promises");
  vi.mocked(fs.opendir)
    .mockImplementationOnce(opendir)
    .mockImplementationOnce(async (path, options) => {
      await writeFile(join(left, "added"), "text");
      return opendir(path, options);
    });
  const { result } = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  expect(result.incomplete).toBe(true);
});
test("バイナリの一致判定と本文表示を区別し、空だった親の置換後は片側の本文も返さない", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  for (const folder of [left, right]) {
    await mkdir(join(folder, "sub"));
    await writeFile(join(folder, "binary"), Buffer.from([0, 1]));
  }
  await writeFile(join(left, "sub", "only"), "content");
  const snapshot = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  const [binary, only] = snapshot.result.rows;
  expect(binary.status).toBe("same");
  expect(await snapshot.read(binary.id)).toEqual({ status: "binary" });
  await rename(join(right, "sub"), join(right, "old"));
  await mkdir(join(right, "sub"));
  expect(await snapshot.read(only.id)).toEqual({ status: "changed" });
});
test("片側だけ空のフォルダーがあるときも差分として示す", async ({
  onTestFinished,
}) => {
  const { left, right } = await fixture(onTestFinished);
  await mkdir(join(left, "empty"));
  await mkdir(join(right, "other"));
  const snapshot = await scanFolders(
    left,
    right,
    "bytes",
    new AbortController().signal,
  );
  expect(snapshot.result.rows).toMatchObject([
    { path: "empty/", status: "left", directory: true },
    { path: "other/", status: "right", directory: true },
  ]);
  expect(snapshot.result.incomplete).toBe(false);
});

test.skipIf(process.getuid?.() === 0)(
  "サイズや更新日時が一致しても開けないファイルを一致と報告しない",
  async ({ onTestFinished }) => {
    const { left, right } = await fixture(onTestFinished);
    for (const side of [left, right]) {
      const file = join(side, "private");
      await writeFile(file, "A");
      await utimes(file, 1000, 1000);
    }
    await chmod(join(left, "private"), 0);
    for (const mode of ["size", "modified"] as const) {
      const { result } = await scanFolders(
        left,
        right,
        mode,
        new AbortController().signal,
      );
      expect(result.incomplete).toBe(true);
      expect(result.rows).toMatchObject([
        { path: "private", status: "unavailable", reason: "unreadable" },
      ]);
    }
  },
);
