import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  DesktopOpenQueue,
  parseDesktopCommand,
  resolveDesktopOpen,
} from "./desktopOpen.ts";

let directory: string;
let firstTree: string;
let secondTree: string;
const fileName = "日本 語.ts";

beforeEach(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "grove-open-request-")),
  );
  firstTree = join(directory, "first");
  secondTree = join(directory, "second");
  await Promise.all(
    [firstTree, secondTree].map(async (tree) => {
      await mkdir(tree);
      await writeFile(join(tree, fileName), "const sample = 1;");
    }),
  );
});
afterEach(async () => rm(directory, { recursive: true, force: true }));

it("Electron の起動形式を区別し、CLI を呼び出したディレクトリでファイルを指定する", () => {
  expect(parseDesktopCommand(["grove"], false, firstTree)).toBeUndefined();
  expect(
    parseDesktopCommand(
      ["electron", "--inspect=0", "/opt/app", "--ozone-platform=x11"],
      true,
      firstTree,
    ),
  ).toBeUndefined();
  expect(
    parseDesktopCommand(
      [
        "electron",
        "/opt/app",
        "--user-data-dir=/tmp/profile",
        "open",
        "--line",
        "7",
        "--",
        fileName,
      ],
      true,
      firstTree,
    ),
  ).toEqual({ open: { file: join(firstTree, fileName), line: 7, column: 1 } });
  expect(
    parseDesktopCommand(
      ["grove", "open", "--column", "8", join(secondTree, fileName)],
      false,
      firstTree,
    ),
  ).toEqual({ open: { file: join(secondTree, fileName), line: 1, column: 8 } });
  expect(
    parseDesktopCommand(["grove", "open", "--", "-file.ts"], false, firstTree),
  ).toEqual({
    open: { file: join(firstTree, "-file.ts"), line: 1, column: 1 },
  });
});

it.each([
  [],
  [""],
  ["x", "y"],
  ["x", "--line", "0"],
  ["x", "--column=-1"],
  ["x", "--line", "2.5"],
  ["x", "--column", "1e2"],
  ["x", "--line", "9007199254740992"],
  ["--unknown", "x"],
  ["x\0.ts"],
  ["語".repeat(1600)],
])("端末の不正な引数を受け付けない %#", (...args) => {
  expect(
    parseDesktopCommand(["grove", "open", ...args], false, firstTree),
  ).toEqual({ usage: expect.stringContaining("Usage: grove open") });
});

it("同名ファイルの有無にかかわらず一意に一致した作業ツリーを返す", async () => {
  const first = { id: "first", cwd: firstTree };
  const second = { id: "second", cwd: secondTree };
  const request = { file: join(secondTree, fileName), line: 2, column: 3 };
  expect(await resolveDesktopOpen(request, [first, second])).toEqual({
    kind: "location",
    location: { session: "second", path: fileName, line: 2, column: 3 },
  });
  expect(await resolveDesktopOpen(request, [first])).toEqual({
    kind: "unavailable",
  });
  expect(
    await resolveDesktopOpen(request, [
      second,
      { id: "nested", cwd: directory },
    ]),
  ).toEqual({ kind: "unavailable" });
  expect(
    await resolveDesktopOpen({ ...request, file: secondTree }, [second]),
  ).toEqual({ kind: "unavailable" });
});

it("アプリの現在位置を作業ツリーに使わず、テキストの .db は読み込みで判定する", async () => {
  const file = join(firstTree, "診断.db");
  await writeFile(file, "通常のUTF-8テキスト");
  const request = { file, line: 1, column: 1 };
  expect(
    await resolveDesktopOpen({ ...request, file: resolve("README.md") }, [
      { id: "invalid", cwd: "" },
    ]),
  ).toEqual({
    kind: "unavailable",
  });
  expect(
    await resolveDesktopOpen(request, [{ id: "first", cwd: firstTree }]),
  ).toEqual({
    kind: "location",
    location: { session: "first", path: "診断.db", line: 1, column: 1 },
  });
});

it("実行記録は通常のテキストエディターで開かない", async () => {
  const file = join(firstTree, "診断.jfr");
  await writeFile(file, "JFRの拡張子");
  expect(
    await resolveDesktopOpen({ file, line: 1, column: 1 }, [
      { id: "first", cwd: firstTree },
    ]),
  ).toEqual({ kind: "unavailable" });
});

it("作業ツリーを指すリンクや作業ツリーから外へ出るリンクを同名ファイルへ置き換えない", async () => {
  const sessions = [
    { id: "first", cwd: firstTree },
    { id: "second", cwd: secondTree },
  ];
  const linkedTree = join(directory, "alias");
  const linkedFile = join(firstTree, "alias.ts");
  await symlink(secondTree, linkedTree);
  await symlink(join(secondTree, fileName), linkedFile);
  for (const file of [
    join(linkedTree, fileName),
    linkedFile,
    join(firstTree, "missing.ts"),
    join(firstTree, ".git"),
  ])
    expect(
      await resolveDesktopOpen({ file, line: 1, column: 1 }, sessions),
    ).toEqual({ kind: "unavailable" });
});

it("2つ目のプロセスから受け取った要求を再検証し、到着順と上限超過を保持する", async () => {
  const queue = new DesktopOpenQueue();
  const request = { file: join(firstTree, fileName), column: 1 };
  expect(queue.accept({ ...request, line: 1, unexpected: true })).toBe(false);
  expect(queue.accept({ ...request, line: 1, file: fileName })).toBe(false);
  expect(queue.accept({ ...request, line: "1" })).toBe(false);
  expect(queue.accept(null)).toBe(false);
  for (let line = 1; line <= 17; line++)
    expect(queue.accept({ ...request, line })).toBe(true);
  const sessions = () => [{ id: "first", cwd: firstTree }];
  for (let line = 1; line <= 16; line++)
    expect(await queue.take(sessions)).toEqual({
      kind: "location",
      location: { session: "first", path: fileName, line, column: 1 },
    });
  expect(await queue.take(sessions)).toEqual({ kind: "queue-full" });
  expect(await queue.take(sessions)).toBeUndefined();
});

it("棄却は受信済みの要求と上限超過だけを消し、その後に届いた要求を開く", async () => {
  const queue = new DesktopOpenQueue();
  const file = join(firstTree, fileName);
  for (let line = 1; line <= 17; line++)
    queue.accept({ file, line, column: 1 });
  queue.discardPending();
  queue.accept({ file, line: 18, column: 3 });
  const sessions = () => [{ id: "first", cwd: firstTree }];
  expect(await queue.take(sessions)).toEqual({
    kind: "location",
    location: { session: "first", path: fileName, line: 18, column: 3 },
  });
  expect(await queue.take(sessions)).toBeUndefined();
});

it("3パスの比較でも待機中のパスの合計を64 KiB以下に制限する", async () => {
  const queue = new DesktopOpenQueue();
  const file = join(firstTree, "a".repeat(4_000));
  const paths = [file, file, file];
  for (let count = 0; count < 6; count++) {
    expect(queue.acceptComparison({ paths })).toBe(true);
  }
  const sessions = () => [];
  expect(await queue.take(sessions)).toEqual({
    kind: "comparison-unavailable",
  });
  expect(queue.acceptComparison({ paths })).toBe(true);
  for (let count = 0; count < 5; count++) {
    expect(await queue.take(sessions)).toEqual({
      kind: "comparison-unavailable",
    });
  }
  expect(await queue.take(sessions)).toEqual({ kind: "queue-full" });
  expect(await queue.take(sessions)).toBeUndefined();
});

it("Electron の開発用起動から3つの比較パスを呼び出した順に受け取る", () => {
  const third = join(secondTree, fileName);
  expect(
    parseDesktopCommand(
      [
        "electron",
        "/opt/app",
        "--user-data-dir=/tmp/profile",
        "compare",
        "--",
        fileName,
        "-left.txt",
        third,
      ],
      true,
      firstTree,
    ),
  ).toEqual({
    compare: {
      paths: [join(firstTree, fileName), join(firstTree, "-left.txt"), third],
    },
  });
});

it.each([
  ["a"],
  ["a", "b", "c", "d"],
  ["a", ""],
  ["a", "b\0"],
  ["a", "語".repeat(1600)],
  ["a", "--unknown"],
])("比較の不正な引数を受け付けない %#", (...args) => {
  expect(
    parseDesktopCommand(["grove", "compare", ...args], false, firstTree),
  ).toEqual({
    usage: expect.stringContaining("Usage: grove compare"),
  });
});

it("比較要求は受信時にも検証し、読めないファイルが一つでもあれば部分結果を返さない", async () => {
  const queue = new DesktopOpenQueue();
  const a = join(firstTree, fileName);
  const b = join(secondTree, fileName);
  const c = join(directory, "3番目.txt");
  expect(queue.acceptComparison({ paths: [a, "./相対パス"] })).toBe(false);
  expect(
    queue.acceptComparison({ paths: [a, b], text: "信頼しない本文" }),
  ).toBe(false);
  expect(queue.acceptComparison({ paths: [a] })).toBe(false);
  expect(queue.acceptComparison({ paths: [a, b, c] })).toBe(true);

  const sessions = () => [];
  expect(await queue.take(sessions)).toEqual({
    kind: "comparison-unavailable",
  });
  await writeFile(c, "3番目の本文");
  expect(queue.acceptComparison({ paths: [c, a, b] })).toBe(true);
  expect(await queue.take(sessions)).toEqual({
    kind: "comparison",
    files: [
      { path: c, text: "3番目の本文" },
      { path: a, text: "const sample = 1;" },
      { path: b, text: "const sample = 1;" },
    ],
  });
  expect(await queue.take(sessions)).toBeUndefined();
});
