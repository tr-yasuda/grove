import { errorWithMessage } from "../../test/errorWithMessage.ts";
import { expect, test, vi } from "vitest";
import { JsonLines } from "./jsonLines.ts";

test.each([
  -1,
  3.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  16 * 1024 * 1024 + 1,
])("処理できない行の最大バイト数 %s を最初に拒否する", (size) => {
  expect(() => new JsonLines(() => {}, size)).toThrow(
    expect.objectContaining({
      name: "RangeError",
      message: expect.stringContaining("limit"),
    }),
  );
});

test("最大0バイトの入力では空のLF行やCRLF行を受け付け、文字が届いたら拒否する", () => {
  const lines: string[] = [];
  const reader = new JsonLines((line) => lines.push(line), 0);
  reader.push(Buffer.from("\n\r"));
  reader.push(Buffer.from("\n"));
  expect(lines).toEqual(["", ""]);
  expect(() => reader.push(Buffer.from("a\n"))).toThrow(
    errorWithMessage(/上限/),
  );
  expect(lines).toEqual(["", ""]);
});

test("上限を超えた行を診断でき、同じ入力の後続行を取り込まない", () => {
  const lines: string[] = [];
  const reader = new JsonLines((line) => lines.push(line), 3);
  expect(() => reader.push(Buffer.from("ok\n名!\nno\n"))).toThrow(
    expect.objectContaining({
      name: "FrameError",
      message: expect.stringContaining("3 バイト"),
    }),
  );
  expect(lines).toEqual(["ok"]);
});

test("改行直後に入力が終了しても空行を追加せず、その後の書き込みを拒否する", () => {
  const lines: string[] = [];
  const reader = new JsonLines((line) => lines.push(line));
  reader.push(Buffer.from("完了\n"));
  reader.end();
  expect(lines).toEqual(["完了"]);
  expect(() => reader.push(Buffer.from("続き"))).toThrow(
    errorWithMessage(/終了/),
  );
});

test("改行を待たずに上限を超えた時点で拒否し、不正な文字コードとは区別する", () => {
  const lines: string[] = [];
  const oversized = new JsonLines((line) => lines.push(line), 1);
  oversized.push(Buffer.from("a"));
  expect(() => oversized.push(Buffer.from("bc"))).toThrow(
    errorWithMessage(/上限/),
  );
  const invalid = new JsonLines((line) => lines.push(line));
  expect(() => invalid.push(Buffer.from([0xff, 0x0a]))).toThrow(
    errorWithMessage(/UTF-8/),
  );
  expect(lines).toEqual([]);
});

test("長い行をマルチバイト文字の途中で分割しても先頭から次の行まで復元する", () => {
  const lines: string[] = [];
  const reader = new JsonLines((line) => lines.push(line));
  const line = "始".repeat(1365) + "🌱" + "終".repeat(2048);
  const bytes = Buffer.from(line + "\r\n次\n");
  // 再利用された領域に前の行が残ると、拡張時にコピーを忘れても同じ文字列を読めてしまう。
  const allocation = vi
    .spyOn(Buffer, "allocUnsafe")
    .mockImplementation((size) => Buffer.alloc(size));
  try {
    reader.push(bytes.subarray(0, 4096));
    expect(lines).toEqual([]);
    reader.push(bytes.subarray(4096));
    expect(lines).toEqual([line, "次"]);
  } finally {
    allocation.mockRestore();
  }
});
