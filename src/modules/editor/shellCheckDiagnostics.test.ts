import { describe, expect, it } from "vitest";
import { decodeShellCheckOutput } from "./shellCheckDiagnostics.ts";

const notQuoted = {
  file: "-",
  line: 2,
  column: 15,
  endLine: 2,
  endColumn: 17,
  code: 2086,
  message: "Double quote to prevent globbing and word splitting.",
  level: "info",
};
const source = '#!/bin/bash\n\tprintf "😺%s" $1\n';
const json = (...comments: object[]) =>
  Buffer.from(JSON.stringify({ comments }));

describe("ShellCheck の診断をエディターの座標に変換する", () => {
  it.each([2148, 1008, 1103, 1071])(
    "方言を確認できない場合は SC%s だけを表示する",
    (code) => {
      const unknownShell = {
        file: "-",
        line: 1,
        column: 1,
        endLine: 1,
        endColumn: 1,
        code,
        message: "Add a shebang or a 'shell' directive.",
        level: "error",
      };
      const report = decodeShellCheckOutput(
        json(unknownShell, notQuoted),
        source.replace("#!/bin/bash", "# no shebang"),
        true,
      );
      expect(report).toEqual({
        diagnostics: [expect.objectContaining({ line: 1, column: 1, code })],
        total: 1,
      });
    },
  );

  it("コマンドの後ろの無効な方言指示で、認識済みの方言の指摘を隠さない", () => {
    const report = decodeShellCheckOutput(
      json(
        {
          ...notQuoted,
          line: 3,
          endLine: 3,
          column: 20,
          endColumn: 20,
          level: "error",
          code: 1103,
        },
        { ...notQuoted, line: 4, endLine: 4 },
      ),
      '#!/bin/sh\nprintf hello\n# shellcheck shell=other\n\tprintf "😺%s" $1\n',
      true,
    );
    expect(report?.diagnostics.map(({ code }) => code)).toEqual([1103, 2086]);
  });

  it("BOM 自体と同じ行の診断を、BOM を表示しないエディターの列へ変換する", () => {
    const report = decodeShellCheckOutput(
      json(
        {
          ...notQuoted,
          line: 1,
          endLine: 1,
          column: 1,
          endColumn: 1,
          level: "error",
          code: 1082,
        },
        { ...notQuoted, line: 1, endLine: 1, column: 19, endColumn: 21 },
      ),
      '\uFEFFecho "😺" hello   $1\n',
      true,
    );
    expect(
      report?.diagnostics.map(({ code, column, endColumn }) => [
        code,
        column,
        endColumn,
      ]),
    ).toEqual([
      [1082, 1, 1],
      [2086, 19, 21],
    ]);
  });

  it("タブと補助文字を含む CRLF 本文で行と UTF-16 の範囲を返す", () => {
    expect(
      decodeShellCheckOutput(
        json(notQuoted),
        source.replaceAll("\n", "\r\n"),
        true,
      ),
    ).toEqual({
      diagnostics: [
        {
          line: 2,
          column: 16,
          endLine: 2,
          endColumn: 18,
          level: "info",
          message: notQuoted.message,
          code: 2086,
        },
      ],
      total: 1,
    });
  });

  it("CRLF の未完のヒアドキュメントの範囲を表示上の行末に収める", () => {
    const source = "#!/bin/bash\r\n: <<EOF\r\n";
    const error = { file: "-", level: "error" };
    const output = json(
      {
        ...error,
        line: 1,
        endLine: 1,
        column: 12,
        endColumn: 12,
        code: 1017,
        message: "Literal carriage return.",
      },
      {
        ...error,
        line: 2,
        endLine: 2,
        column: 5,
        endColumn: 9,
        code: 1044,
        message: "Couldn't find end token.",
      },
      {
        ...error,
        line: 2,
        endLine: 2,
        column: 8,
        endColumn: 8,
        code: 1017,
        message: "Literal carriage return.",
      },
      {
        ...error,
        line: 3,
        endLine: 3,
        column: 1,
        endColumn: 1,
        code: 1072,
        message: "Here document was not correctly terminated.",
      },
    );
    expect(
      decodeShellCheckOutput(output, source, true)?.diagnostics.map(
        ({ code, line, column, endColumn }) => [code, line, column, endColumn],
      ),
    ).toEqual([
      [1017, 1, 12, 12],
      [1044, 2, 5, 8],
      [1017, 2, 8, 8],
      [1072, 3, 1, 1],
    ]);
  });

  it("最初の100件に絞って表示しても合計件数を保持する", () => {
    const message = "x".repeat(1_000);
    const comments = Array.from({ length: 101 }, (_, index) => ({
      ...notQuoted,
      code: 2000 + index,
      message: message + "extra",
    }));
    const display = decodeShellCheckOutput(json(...comments), source, true);
    expect(display?.total).toBe(101);
    expect(
      display?.diagnostics.map(({ code, message }) => [code, message]),
    ).toEqual(
      Array.from({ length: 100 }, (_, index) => [2000 + index, message]),
    );
  });

  it("指摘なしを成功として返す", () => {
    expect(decodeShellCheckOutput(json(), source, false)).toEqual({
      diagnostics: [],
      total: 0,
    });
  });

  it.each([
    ["空の JSON", Buffer.alloc(0), true],
    ["配列だけの旧形式", Buffer.from("[]"), true],
    ["指摘と終了コードが矛盾", json(notQuoted), false],
    ["空の診断と終了コードが矛盾", json(), true],
    ["標準入力以外の診断", json({ ...notQuoted, file: "other.sh" }), true],
    ["未知の重要度", json({ ...notQuoted, level: "fatal" }), true],
    ["存在しない開始行", json({ ...notQuoted, line: 5 }), true],
    ["存在しない終了行", json({ ...notQuoted, endLine: 5 }), true],
    ["存在しない開始列", json({ ...notQuoted, column: 40 }), true],
    ["存在しない終了列", json({ ...notQuoted, endColumn: 40 }), true],
    ["行の前後が逆", json({ ...notQuoted, line: 3, column: 1 }), true],
    [
      "同じ行で列の前後が逆",
      json({ ...notQuoted, column: 17, endColumn: 15 }),
      true,
    ],
  ] as const)(
    "%sを受け取った場合は移動先を作らない",
    (_case, output, issues) => {
      expect(decodeShellCheckOutput(output, source, issues)).toBeUndefined();
    },
  );
});
