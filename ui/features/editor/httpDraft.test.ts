import { expect, test } from "vitest";
import { httpDraft, type RequestDraftTarget } from "./httpDraft.ts";

const base = "http://[::1]:4040/api/";
const pathTarget = {
  method: "GET",
  path: "/orders/{id}",
  parameters: [{ name: "id", location: "path", type: "string" }],
} satisfies RequestDraftTarget;

test.each([
  ["空のパス変数", ""],
  ["不正なUnicode", "\ud800"],
  ["親ディレクトリ", ".."],
])("%sでは別のパスに送信する下書きを作らない", (_, value) => {
  expect(httpDraft(pathTarget, base, [value])).toBeUndefined();
});

test("パスとクエリの区切り文字を値として送り、接続先とリクエスト行を保つ", () => {
  const target = {
    ...pathTarget,
    parameters: [
      ...pathTarget.parameters,
      { name: "q&mode()", location: "query", type: "string" },
    ],
  } satisfies RequestDraftTarget;
  expect(httpDraft(target, base, ["a/'!()*", "二\nGET /other?x=1"])).toBe(
    "GET http://[::1]:4040/api/orders/a%2F%27%21%28%29%2A?q%26mode%28%29=%E4%BA%8C%0AGET%20%2Fother%3Fx%3D1",
  );
});

test.each([
  ["boolean", "true", "true"],
  ["boolean", "false", "false"],
  ["boolean", "TRUE", undefined],
  ["boolean", "0", undefined],
  ["integer", "-3", "-3"],
  ["integer", "01", undefined],
  ["integer", "1.5", undefined],
  ["number", "-1.25e+2", "-1.25e%2B2"],
  ["number", "1e309", undefined],
  ["number", "NaN", undefined],
] as const)(
  "%s のクエリに %s を入力した場合の送信可否と値を保つ",
  (type, value, encoded) => {
    const target = {
      method: "GET",
      path: "/orders",
      parameters: [{ name: "q", location: "query", type }],
    } satisfies RequestDraftTarget;
    expect(httpDraft(target, base, [value])).toBe(
      encoded === undefined
        ? undefined
        : `GET http://[::1]:4040/api/orders?q=${encoded}`,
    );
  },
);

test("下書き全体が512 KiBを超えた場合は .http ファイルへ貼り付けられない値を出さない", () => {
  const target = {
    method: "GET",
    path: "/orders",
    parameters: [{ name: "q", location: "query", type: "string" }],
  } satisfies RequestDraftTarget;
  const prefix = "GET http://[::1]:4040/api/orders?q=";
  const maxValue = "a".repeat(512 * 1024 - prefix.length);
  expect(httpDraft(target, base, [maxValue])).toBe(prefix + maxValue);
  expect(httpDraft(target, base, [maxValue + "a"])).toBeUndefined();
});

test("代入する値の定義がないパス変数を下書きに残さない", () => {
  const target = { method: "GET", path: "/orders/{id}", parameters: [] };
  expect(httpDraft(target, base)).toBeUndefined();
});
