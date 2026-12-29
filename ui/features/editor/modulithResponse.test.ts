import { expect, test } from "vitest";
import type { HttpRequest } from "../../../src/modules/http/request.ts";
import type { HttpResult } from "../../../src/modules/http/transport.ts";
import { inspectModulithResponse } from "./modulithResponse.ts";

const request: HttpRequest = {
  line: 1,
  method: "GET",
  url: "http://localhost:8080/management/modulith/?test=1",
  headers: [],
  body: "",
};
const response: Extract<HttpResult, { kind: "response" }> = {
  kind: "response",
  status: 200,
  headers: [
    [
      "content-type",
      "application/vnd.spring-boot.actuator.v3+json;charset=UTF-8",
    ],
  ],
  truncated: false,
  body: "{}",
};
const shop = {
  displayName: "Shop",
  basePackage: "fixture.shop",
  dependencies: [],
};

test("ID が同じ表示名を区別し、宣言上の許可と入れ子から辺を補わない", () => {
  const body = JSON.stringify({
    sales: {
      ...shop,
      parent: "main",
      allowedDependencies: ["catalog", "main"],
      dependencies: [
        { target: "catalog", types: ["USES_COMPONENT", "ENTITY"] },
      ],
    },
    catalog: shop,
    main: { ...shop, nested: ["sales"] },
  });
  expect(inspectModulithResponse(request, { ...response, body })).toEqual({
    kind: "graph",
    graph: {
      modules: ["sales", "catalog", "main"].map((id) => ({
        id,
        displayName: "Shop",
        basePackage: "fixture.shop",
      })),
      dependencies: [
        {
          source: {
            id: "sales",
            displayName: "Shop",
            basePackage: "fixture.shop",
          },
          target: {
            id: "catalog",
            displayName: "Shop",
            basePackage: "fixture.shop",
          },
          types: ["ENTITY", "USES_COMPONENT"],
        },
      ],
    },
  });
});

test.each([
  ["空白の ID", { " ": shop }],
  ["モジュールの形式", { sales: null }],
  ["表示名の欠落", { sales: { ...shop, displayName: undefined } }],
  ["基底パッケージの欠落", { sales: { ...shop, basePackage: undefined } }],
  ["依存一覧の欠落", { sales: { ...shop, dependencies: undefined } }],
  ["依存の形式", { sales: { ...shop, dependencies: [false] } }],
  [
    "依存先IDの欠落",
    { sales: { ...shop, dependencies: [{ types: ["DEFAULT"] }] } },
  ],
  [
    "存在しない依存先",
    {
      sales: {
        ...shop,
        dependencies: [{ target: "missing", types: ["DEFAULT"] }],
      },
    },
  ],
  [
    "依存種別が配列でない",
    {
      sales: { ...shop, dependencies: [{ target: "sales", types: "DEFAULT" }] },
    },
  ],
  [
    "空の依存種別",
    { sales: { ...shop, dependencies: [{ target: "sales", types: [] }] } },
  ],
  [
    "配列内の不正な依存種別",
    {
      sales: {
        ...shop,
        dependencies: [{ target: "sales", types: ["DEFAULT", 1] }],
      },
    },
  ],
  [
    "同じ依存先の重複",
    {
      sales: {
        ...shop,
        dependencies: [
          { target: "sales", types: ["DEFAULT"] },
          { target: "sales", types: ["ENTITY"] },
        ],
      },
    },
  ],
  ["配列のルート", []],
  ["null のルート", null],
  ["文字列のルート", "modules"],
])("%sから不完全な依存関係を返さない", (_, value) => {
  expect(
    inspectModulithResponse(request, {
      ...response,
      body: JSON.stringify(value),
    }),
  ).toEqual({
    kind: "problem",
    problem: "format",
  });
});

test("構文が途中の JSON として届いたときは読み取れない旨を返す", () => {
  expect(
    inspectModulithResponse(request, { ...response, body: '{"sales":' }),
  ).toEqual({
    kind: "problem",
    problem: "format",
  });
});

test("別名の URL は空の JSON、無関係の JSON と JSON 以外の応答を取り込まない", () => {
  const custom = { ...request, url: "http://localhost:8080/actuator/info" };
  expect(inspectModulithResponse(custom, response)).toBeUndefined();
  expect(
    inspectModulithResponse(custom, {
      ...response,
      body: '{"build":{"version":"1"}}',
    }),
  ).toBeUndefined();
  expect(
    inspectModulithResponse(custom, {
      ...response,
      headers: [["content-type", "text/plain"]],
      body: JSON.stringify({ sales: shop }),
    }),
  ).toBeUndefined();
});

test("別名の Actuator が数値を多数返しても依存表示の上限として扱わない", () => {
  const counters = {
    ...request,
    url: "http://localhost:8080/actuator/custom-counters",
  };
  const body = JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 2049 }, (_, index) => [`counter${index}`, index]),
    ),
  );
  expect(
    inspectModulithResponse(counters, { ...response, body }),
  ).toBeUndefined();
});

test("GET 以外は標準パスの JSON でも通常の HTTP 応答のまま扱う", () => {
  expect(
    inspectModulithResponse(
      { ...request, method: "POST" },
      { ...response, body: JSON.stringify({ sales: shop }) },
    ),
  ).toBeUndefined();
});

test.each(["text/plain", "application/json"])(
  "標準名のパスでも %s の空オブジェクトは Modulith として表示しない",
  (mediaType) => {
    expect(
      inspectModulithResponse(request, {
        ...response,
        headers: [["Content-Type", mediaType]],
      }),
    ).toBeUndefined();
  },
);

test("標準名でも通常の JSON は形式が合うときだけ手動表示の候補にする", () => {
  const generic = {
    ...response,
    headers: [["Content-Type", "application/json"]] as [string, string][],
  };
  expect(
    inspectModulithResponse(request, {
      ...generic,
      body: '{"build":{"version":"1"}}',
    }),
  ).toBeUndefined();
  expect(
    inspectModulithResponse(request, {
      ...generic,
      body: JSON.stringify({ sales: shop }),
    })?.kind,
  ).toBe("candidate");
});

test("HTTP の容量内でも大量の種別を含む1辺は依存表示に渡さない", () => {
  const types = Array.from({ length: 40_000 }, (_, index) =>
    index.toString(36),
  );
  const body = JSON.stringify({
    sales: { ...shop, dependencies: [{ target: "catalog", types }] },
    catalog: shop,
  });
  expect(new TextEncoder().encode(body).length).toBeLessThan(256 * 1024);
  const result = inspectModulithResponse(request, { ...response, body });
  expect(result?.kind === "problem" && result.problem).toBe("limits");
  const custom = { ...request, url: "http://localhost:8080/architecture" };
  expect(
    inspectModulithResponse(custom, { ...response, body }),
  ).toBeUndefined();
});

test.each([
  [
    "モジュール数",
    Object.fromEntries(
      Array.from({ length: 2049 }, (_, index) => [`m${index}`, shop]),
    ),
  ],
  ["モジュール ID の長さ", { ["m".repeat(1025)]: shop }],
  ["表示名の長さ", { sales: { ...shop, displayName: "名".repeat(1025) } }],
  [
    "基底パッケージの長さ",
    { sales: { ...shop, basePackage: "p".repeat(1025) } },
  ],
  [
    "種別の名前の長さ",
    {
      sales: {
        ...shop,
        dependencies: [{ target: "catalog", types: ["T".repeat(65)] }],
      },
      catalog: shop,
    },
  ],
  [
    "複数の辺にまたがる種別数",
    {
      sales: {
        ...shop,
        dependencies: [
          {
            target: "catalog",
            types: Array.from({ length: 32 }, (_, index) => `KIND_${index}`),
          },
          { target: "main", types: ["OTHER"] },
        ],
      },
      catalog: shop,
      main: shop,
    },
  ],
])("%sの上限を超えた応答は元の本文を確認できるようにする", (_, payload) => {
  expect(
    inspectModulithResponse(request, {
      ...response,
      body: JSON.stringify(payload),
    }),
  ).toEqual({
    kind: "problem",
    problem: "limits",
  });
});
