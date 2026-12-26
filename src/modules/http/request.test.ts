import { expect, test } from "vitest";
import { requestAtLine } from "./request.ts";

test("カーソルを置いたブロックの前後を除き、本文のUTF-8とCRLFを維持する", () => {
  const source = [
    "GET http://127.0.0.1:3000/first",
    "### 2件目",
    "# フォームを送信する",
    "POST http://localhost:3000/forms?",
    "Content-Type: text/html",
    "",
    "<name>試験</name>",
    "<value>2</value>",
    "### 3件目",
    "GET http://[::1]:3000/last",
  ].join("\r\n");
  expect(requestAtLine(source, 8)).toEqual({
    kind: "preview",
    request: {
      line: 4,
      method: "POST",
      url: "http://localhost:3000/forms?",
      headers: [["Content-Type", "text/html"]],
      body: "<name>試験</name>\r\n<value>2</value>",
    },
  });
});

test.each([
  ["外部の URL", "GET http://example.invalid/", "destination"],
  ["相対 URL", "GET /orders", "destination"],
  ["HTTPS", "GET https://localhost/", "destination"],
  ["URL内の認証情報", "GET http://name@localhost/orders", "destination"],
  ["HTTPフレーミング", "POST http://localhost/\nContent-Length: 0", "header"],
  ["Host の上書き", "GET http://localhost/\nHost: other.invalid", "header"],
  ["ヘッダーの重複", "GET http://localhost/\nX-Name: 1\nx-name: 2", "header"],
  ["テンプレート", "POST http://localhost/\n\n{{payload}}", "unsupported"],
  ["ファイル参照", "POST http://localhost/\n\n< payload.txt", "unsupported"],
  ["レスポンススクリプト", "GET http://localhost/\n\n> {%\n%}", "unsupported"],
  [
    "ヘッダー上限",
    `GET http://localhost/\nX-Large: ${"a".repeat(16 * 1024)}`,
    "headerSize",
  ],
  [
    "ヘッダーの先頭空白を含む上限",
    `GET http://localhost/\nX-Large:${" ".repeat(16 * 1024)}ok`,
    "headerSize",
  ],
  ["本文上限", `POST http://localhost/\n\n${"あ".repeat(90_000)}`, "bodySize"],
  [
    "ファイル上限",
    `POST http://localhost/\n\n${"a".repeat(512 * 1024)}`,
    "fileSize",
  ],
])("%sがあるリクエストを確認時に拒否する", (_, text, problem) => {
  expect(requestAtLine(text, 1)).toEqual({ kind: "invalid", problem });
});

test("ヘッダー両端の空白のみを除き、途中の空白と NBSP は送信値に残す", () => {
  expect(
    requestAtLine("GET http://localhost/\nX-Name:\t a  b\u00a0 \t", 2),
  ).toMatchObject({
    kind: "preview",
    request: { headers: [["X-Name", "a  b\u00a0"]] },
  });
});
