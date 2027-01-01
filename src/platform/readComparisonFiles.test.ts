import { execFileSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as worktreeFiles from "../modules/git/files.ts";
import {
  comparisonPathPrefixes,
  readComparisonFiles,
} from "./readComparisonFiles.ts";

let directory: string;

beforeEach(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "grove-comparison-files-")),
  );
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it("セッション外の3つの入力を指定された順に読み、BOM と各行の改行を保つ", async () => {
  const third = join(directory, "日本 語.txt");
  const first = join(directory, "first.txt");
  const second = join(directory, "second.txt");
  await writeFile(third, "\uFEFF三番目\r\n二行目\r三行目\n末尾");
  await writeFile(first, "first\n");
  await writeFile(second, "");

  await expect(readComparisonFiles([third, first, second])).resolves.toEqual([
    { path: third, text: "\uFEFF三番目\r\n二行目\r三行目\n末尾" },
    { path: first, text: "first\n" },
    { path: second, text: "" },
  ]);
  expect(await readFile(third, "utf8")).toBe(
    "\uFEFF三番目\r\n二行目\r三行目\n末尾",
  );
});

it("8 MiB の通常ファイルを比較でき、1バイトでも上限を超えると要求全体が失敗する", async () => {
  const first = join(directory, "first.txt");
  const limit = join(directory, "limit.txt");
  const maxBytes = 8 * 1024 * 1024;
  await writeFile(first, "normal\n");
  await writeFile(limit, Buffer.alloc(maxBytes, 0x61));

  const files = await readComparisonFiles([first, limit]);
  expect(files).toHaveLength(2);
  expect(files[0]).toEqual({ path: first, text: "normal\n" });
  expect(files[1]?.path).toBe(limit);
  expect(files[1]?.text.length).toBe(maxBytes);
  expect(files[1]?.text.at(-1)).toBe("a");

  await truncate(limit, maxBytes + 1);
  const read = vi.spyOn(worktreeFiles, "readCheckedBytes");
  try {
    await expect(readComparisonFiles([first, limit])).rejects.toThrow(/8 MiB/);
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});

it.each([
  {
    description: "不正な UTF-8",
    input: Buffer.from([0xe3, 0x81]),
    expected: /utf-8/i,
  },
  {
    description: "NUL を含む本文",
    input: Buffer.from("a\0b"),
    expected: /バイナリファイル/,
  },
])(
  "3件の最後に$descriptionがあると要求全体が失敗する",
  async ({ input, expected }) => {
    const first = join(directory, "first.txt");
    const second = join(directory, "second.txt");
    const invalid = join(directory, "invalid.txt");
    await writeFile(first, "first");
    await writeFile(second, "second");
    await writeFile(invalid, input);

    await expect(readComparisonFiles([first, second, invalid])).rejects.toThrow(
      expected,
    );
  },
);

it("存在しないパス、ディレクトリー、リンクを含む要求は失敗する", async () => {
  const regular = join(directory, "regular.txt");
  const other = join(directory, "other");
  await mkdir(other);
  const hardLink = join(directory, "hard.txt");
  const symbolicLink = join(directory, "symbolic.txt");
  const directoryLink = join(directory, "directory-link");
  await writeFile(regular, "regular");
  await writeFile(join(other, "file.txt"), "other");
  await link(join(other, "file.txt"), hardLink);
  await writeFile(join(other, "separate.txt"), "separate");
  await symlink(regular, symbolicLink);
  await symlink(other, directoryLink, "dir");

  await expect(
    readComparisonFiles([regular, join(directory, "missing.txt")]),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    readComparisonFiles([regular, `${other}/../regular.txt`]),
  ).resolves.toHaveLength(2);
  for (const invalid of [
    other,
    symbolicLink,
    hardLink,
    join(directoryLink, "separate.txt"),
    `${directoryLink}/../regular.txt`,
  ]) {
    await expect(readComparisonFiles([regular, invalid])).rejects.toThrow(
      /通常ファイル/,
    );
  }
});

it.skipIf(process.platform === "win32")(
  "FIFO を含む要求は書き手の接続を待たずに失敗する",
  async () => {
    const regular = join(directory, "regular.txt");
    const fifo = join(directory, "fifo");
    await writeFile(regular, "regular");
    execFileSync("mkfifo", [fifo]);

    await expect(readComparisonFiles([regular, fifo])).rejects.toThrow(
      /通常ファイル/,
    );
  },
);

it("後続の入力の読み込み中に先に読んだパスが置き換わると要求全体が失敗する", async () => {
  const first = join(directory, "first.txt");
  const second = join(directory, "second.txt");
  const replacement = join(directory, "replacement.txt");
  await writeFile(first, "first");
  await writeFile(second, "second");
  await writeFile(replacement, "replacement");
  const read = worktreeFiles.readCheckedBytes;
  const duringRead = vi
    .spyOn(worktreeFiles, "readCheckedBytes")
    .mockImplementation(async (file, options) => {
      const bytes = await read(file, options);
      if (file.file === second) await rename(replacement, first);
      return bytes;
    });

  try {
    await expect(readComparisonFiles([first, second])).rejects.toThrow(
      /読み込み中/,
    );
  } finally {
    duringRead.mockRestore();
  }
  expect(await readFile(first, "utf8")).toBe("replacement");
});

it("絶対パス2件または3件だけを受け付ける", async () => {
  const regular = join(directory, "regular.txt");
  await writeFile(regular, "regular");

  for (const paths of [[], [regular], Array(4).fill(regular)]) {
    await expect(readComparisonFiles(paths)).rejects.toThrow(/2件または3件/);
  }
  await expect(readComparisonFiles([regular, "relative.txt"])).rejects.toThrow(
    /絶対パス/,
  );
});

it.runIf(process.platform === "darwin")(
  "macOS の /tmp から明示した通常ファイルを比較する",
  async () => {
    const root = await mkdtemp("/tmp/grove-comparison-alias-");
    try {
      const path = join(root, "変更前.txt");
      await writeFile(path, "比較元");
      await expect(readComparisonFiles([path, path])).resolves.toEqual([
        { path, text: "比較元" },
        { path, text: "比較元" },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "linux")(
  "サイズがゼロと報告される仮想ファイルを空のテキストとして扱わない",
  async () => {
    const empty = join(directory, "empty");
    await writeFile(empty, "");
    await expect(readComparisonFiles([empty, "/proc/uptime"])).rejects.toThrow(
      /読み込み中/,
    );
  },
);

it("Windows の両方の区切りで親に戻る直前を調べ、Linux の名前中のバックスラッシュは保つ", () => {
  expect(comparisonPathPrefixes("C:/work/link/../file.txt", "\\")).toEqual([
    "C:\\work\\link",
  ]);
  expect(comparisonPathPrefixes("C:\\work/link\\../file.txt", "\\")).toEqual([
    "C:\\work\\link",
  ]);
  expect(comparisonPathPrefixes("//host/share/link/../file.txt", "\\")).toEqual(
    ["\\\\host\\share\\link"],
  );
  expect(comparisonPathPrefixes("/work/link\\../file.txt", "/")).toEqual([]);
});
