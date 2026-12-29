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

const slashDelimitedTarget = {
  ...pathTarget,
  expansion: "openFeign",
} satisfies RequestDraftTarget;

test("スラッシュ区切りを使うパス値でも、各区間の文字をエンコードする", () => {
  expect(httpDraft(slashDelimitedTarget, base, ["a/和?b"])).toBe(
    "GET http://[::1]:4040/api/orders/a/%E5%92%8C%3Fb",
  );
});

test.each(["a/../b", "./a", "/a", "a/", "a//b"])(
  "スラッシュ区切りのパス値 %s がドット区間や空の区間を作るときは下書きを作らない",
  (value) => {
    expect(httpDraft(slashDelimitedTarget, base, [value])).toBeUndefined();
  },
);

const openFeignTarget = {
  method: "GET",
  path: "/items/{id}",
  expansion: "openFeign",
  parameters: [
    { name: "id", location: "path", type: "string" },
    { name: "q", location: "query", type: "string" },
  ],
} as const;

test.each([
  ["foo%2Fbar", "q/r", "/items/foo/bar?q=q/r"],
  ["foo%2fbar", "a%20b", "/items/foo%2fbar?q=a%20b"],
  ["foo%2Fbar", "", "/items/foo/bar?q"],
  ["a/%2E/b", "a%20b!", "/items/a/%252E/b?q=a%2520b%21"],
  ["a%2G", "a%2", "/items/a%252G?q=a%252"],
  ["foo", "a%26mode%3Dadmin", "/items/foo?q=a%26mode%3Dadmin"],
] as const)(
  "OpenFeign の値 %s と %s を既定の形式で展開する",
  (id, query, expected) => {
    expect(
      httpDraft(openFeignTarget, "http://localhost:4040/context", [id, query]),
    ).toBe(`GET http://localhost:4040/context${expected}`);
  },
);

test.each(["a%2F%2E%2E%2Fb", "a%2f%2e%2e%2fb", "a%2F%2Fb", "%2Ffoo", "a%20%"])(
  "エンコード済みのパス値 %s がドット区間や空の区間、不正な URL を作る場合は下書きを出さない",
  (id) => {
    expect(
      httpDraft(openFeignTarget, "http://localhost:4040", [id, ""]),
    ).toBeUndefined();
  },
);

test("OpenFeign の空のパスを接続先のパスに追加せず、明示ルートならスラッシュを残す", () => {
  const target = {
    method: "GET",
    path: "",
    expansion: "openFeign",
    parameters: [],
  } as const;
  expect(httpDraft(target, "http://localhost:4040/base")).toBe(
    "GET http://localhost:4040/base",
  );
  expect(
    httpDraft({ ...target, path: "/" }, "http://localhost:4040/base"),
  ).toBe("GET http://localhost:4040/base/");
  expect(httpDraft(target, "http://localhost:4040")).toBe(
    "GET http://localhost:4040/",
  );
});

test("別の変数付きルートにも届く値で Micronaut の下書きを作らない", () => {
  const target: RequestDraftTarget = {
    method: "GET",
    path: "/orders/{id}/view",
    parameters: [{ name: "id", location: "path", type: "string" }],
    overlappingPaths: {
      paths: ["/orders/other/{action}", "/orders/latest/{action}"],
      indexes: [1],
    },
  };
  expect(
    httpDraft(target, "http://localhost:4040/api", ["latest"]),
  ).toBeUndefined();
  expect(httpDraft(target, "http://localhost:4040/api", ["42"])).toBe(
    "GET http://localhost:4040/api/orders/42/view",
  );
  expect(httpDraft(target, "http://localhost:4040/api", ["other"])).toBe(
    "GET http://localhost:4040/api/orders/other/view",
  );
});
