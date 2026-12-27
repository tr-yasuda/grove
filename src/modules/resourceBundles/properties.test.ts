import { expect, it } from "vitest";
import { parseProperties } from "./properties.ts";

it("継続行とエスケープされた区切りを読み、同じキーの全定義と先頭行を保持する", () => {
  const parsed = parseProperties(
    "# 説明\\\r\n" +
      "\tpath\\:name : los\\\r\n" +
      " \t segundos\\r\\t\\f\\n\r" +
      "path\\u003Aname=\u00e9\\z\\\\\r" +
      "empty\r" +
      "=empty-key\n",
  );
  expect([...parsed]).toEqual([
    [
      "path:name",
      [
        {
          line: 2,
          value: "lossegundos\r\t\f\n",
          sourceText: "\tpath\\:name : los\\\n \t segundos\\r\\t\\f\\n",
        },
        { line: 4, value: "éz\\", sourceText: "path\\u003Aname=é\\z\\\\" },
      ],
    ],
    ["empty", [{ line: 5, value: "", sourceText: "empty" }]],
    ["", [{ line: 6, value: "empty-key", sourceText: "=empty-key" }]],
  ]);
});

it("不正な Unicode エスケープを欠落にせず、定義が始まる行を伝える", () => {
  expect(() => parseProperties("valid=ok\ninvalid=\\\n  \\u01Y9\n")).toThrow(
    expect.objectContaining({ line: 2 }),
  );
});

it("継続記号だけの行の後に来たコメントを定義に数えない", () => {
  const parsed = parseProperties(
    "\\\n # コメント\nvalue=\\\n # 値の一部\ntrailing=\\",
  );
  expect(
    [...parsed].map(([key, definitions]) => [key, definitions[0].value]),
  ).toEqual([
    ["value", "# 値の一部"],
    ["trailing", ""],
  ]);
});

it("空の継続行がファイル末尾にある場合は CRLF と LF を区別する", () => {
  expect(parseProperties("\\\r\n").size).toBe(0);
  expect(parseProperties("\\\n").get("")).toEqual([
    { line: 1, value: "", sourceText: "\\" },
  ]);
});
