import { expect, test } from "vitest";
import { requestAtLine } from "../src/modules/http/request.ts";
import { readOpenApi } from "../ui/features/editor/openApiDocument.ts";
import { httpDraft } from "../ui/features/editor/httpDraft.ts";

import { openApiSharedParameters } from "./fixtures/openApiSharedParameters.ts";

const base = "http://127.0.0.1:4040/api";

function listing(document: object) {
  const result = readOpenApi(
    "catalog.json",
    JSON.stringify({ openapi: "3.1.0", ...document }),
  );
  expect(result.kind).toBe("operations");
  if (result.kind !== "operations") throw new Error(result.kind);
  return result;
}

test("ローカルの参照と操作による上書きからパスとクエリを組み立てる", () => {
  const { operations } = listing({
    components: {
      pathItems: {
        item: {
          parameters: [{ $ref: "#/components/parameters/item~1id" }],
          get: {
            parameters: [
              {
                name: "q",
                in: "query",
                required: true,
                schema: { type: "string" },
              },
              {
                name: "optional",
                in: "query",
                schema: { type: "string", default: "省略" },
              },
            ],
          },
        },
      },
      parameters: {
        "item/id": {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      },
    },
    servers: [{ url: "https://example.invalid/production" }],
    paths: { "/products/{id}": { $ref: "#/components/pathItems/item" } },
  });
  const operation = operations[0];
  expect(httpDraft(operation, base, ["赤/青"])).toBeUndefined();
  const draft = httpDraft(operation, base, ["赤/青", "在庫 あり&sort=0"]);
  const url =
    "http://127.0.0.1:4040/api/products/%E8%B5%A4%2F%E9%9D%92?q=%E5%9C%A8%E5%BA%AB%20%E3%81%82%E3%82%8A%26sort%3D0";
  expect(draft).toBe(`GET ${url}`);
  expect(requestAtLine(draft ?? "", 1)).toEqual({
    kind: "preview",
    request: { line: 1, method: "GET", url, headers: [], body: "" },
  });

  const shared = {
    name: "q",
    in: "query",
    required: true,
    schema: { type: "string" },
  };
  const { operations: overrides } = listing({
    paths: {
      "/products": {
        parameters: [shared],
        get: { parameters: [{ ...shared, required: false }] },
      },
    },
  });
  expect(httpDraft(overrides[0], base)).toBe(
    "GET http://127.0.0.1:4040/api/products",
  );
});

test("認証、必須本文、未解決の入力を省いて下書きを作らない", () => {
  const { operations, unresolvedPaths } = listing({
    security: [{ apiKey: [] }],
    components: {
      requestBodies: { order: { required: true, content: {} } },
      parameters: { circle: { $ref: "#/components/parameters/circle" } },
    },
    paths: {
      "/private": { get: {} },
      "/public": {
        get: {
          security: [],
          responses: { "200": { $ref: "https://example.invalid/response" } },
        },
      },
      "/anonymous": { get: { security: [{ apiKey: [] }, {}] } },
      "/body": {
        post: {
          security: [],
          requestBody: { $ref: "#/components/requestBodies/order" },
        },
      },
      "/header": {
        get: {
          security: [],
          parameters: [
            {
              name: "X-Mode",
              in: "header",
              required: true,
              schema: { type: "string" },
            },
          ],
        },
      },
      "/external-input": {
        get: {
          security: [],
          parameters: [{ $ref: "./example.yaml#/parameter" }],
        },
      },
      "/cycle": {
        get: {
          security: [],
          parameters: [{ $ref: "#/components/parameters/circle" }],
        },
      },
      "/unresolved-path": {
        $ref: "https://example.invalid/path",
        get: { security: [] },
      },
      "/undeclared/{id}": { get: { security: [] } },
      "/trace": { trace: { security: [] } },
    },
  });
  const problems = Object.fromEntries(
    operations.map((operation) => [operation.path, operation.problem]),
  );
  expect(problems).toEqual({
    "/private": "security",
    "/public": undefined,
    "/anonymous": undefined,
    "/body": "requestBody",
    "/header": "parameters",
    "/external-input": "reference",
    "/cycle": "reference",
    "/undeclared/{id}": "parameters",
    "/trace": "method",
  });
  expect(unresolvedPaths).toEqual(["/unresolved-path"]);
  expect(
    operations.flatMap((operation) => httpDraft(operation, base) ?? []),
  ).toEqual([
    "GET http://127.0.0.1:4040/api/public",
    "GET http://127.0.0.1:4040/api/anonymous",
  ]);
});

test("ローカル URL の権限とパスを変える入力を拒否する", () => {
  const { operations } = listing({
    paths: {
      "/{name}": {
        get: {
          parameters: [
            {
              name: "name",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
        },
      },
      "//example.invalid": { get: {} },
      "/%2E./target": { get: {} },
      "/target?unexpected=1": { get: {} },
    },
  });
  const [operation, ...unsafePaths] = operations;
  for (const url of [
    "https://localhost",
    "http://example.invalid",
    "http://127.0.0.1@localhost",
    "http://127.0.0.1:0",
    "http://127.0.0.1:65536",
    "http://127.0.0.1\\another",
    "http://127.0.0.1/a/%2e%2E/b",
    "http://127.0.0.1/a#fragment",
    "http://127.0.0.1/a?query=x",
  ])
    expect(httpDraft(operation, url, ["ok"]), url).toBeUndefined();
  for (const path of unsafePaths)
    expect(httpDraft(path, base), path.path).toBeUndefined();
  expect(httpDraft(operation, base, [".."])).toBeUndefined();
  expect(httpDraft(operation, base, ["%2e."])).toBe(
    "GET http://127.0.0.1:4040/api/%252e.",
  );
  expect(httpDraft(operation, "http://[::1]:4040", ["/?#@"])).toBe(
    "GET http://[::1]:4040/%2F%3F%23%40",
  );
});

test("編集中の文書が無効か上限を超えていれば操作を表示しない", () => {
  for (const source of [
    "openapi: 3.0.3",
    "openapi: 3.1.0\npaths:\n  /products: [",
    "openapi: 3.1.0\n---\nopenapi: 3.1.0",
    "openapi: 3.1.0\nopenapi: 3.1.1",
  ])
    expect(readOpenApi("openapi.yaml", source)).toEqual({ kind: "invalid" });
  expect(readOpenApi("openapi.yml", "あ".repeat(175_000))).toEqual({
    kind: "tooLarge",
  });
});

test("ベースパスのスラッシュを保ち、参照したパスに固有のパラメーターを追加する", () => {
  const parameter = {
    name: "id",
    in: "path",
    required: true,
    schema: { type: "string" },
  };
  const { operations, unresolvedPaths } = listing({
    components: {
      pathItems: {
        item: { get: {} },
        withParameters: { get: {}, parameters: [parameter] },
      },
    },
    paths: {
      "/items/{id}": {
        $ref: "#/components/pathItems/item",
        parameters: [parameter],
      },
      "/ambiguous/{id}": {
        $ref: "#/components/pathItems/withParameters",
        parameters: [parameter],
      },
    },
  });
  expect(unresolvedPaths).toEqual(["/ambiguous/{id}"]);
  expect(httpDraft(operations[0], "http://localhost/api//", ["123"])).toBe(
    "GET http://localhost/api//items/123",
  );
});

test("多数のパスが同じ長い参照列を共有しても各パスの操作を取得する", () => {
  const size = 300;
  const pathItems = Object.fromEntries(
    Array.from({ length: size }, (_, index) => [
      `item${index}`,
      index === size - 1
        ? { get: {} }
        : { $ref: `#/components/pathItems/item${index + 1}` },
    ]),
  );
  const paths = Object.fromEntries(
    Array.from({ length: size }, (_, index) => [
      `/items/${index}`,
      { $ref: "#/components/pathItems/item0" },
    ]),
  );
  const { operations, unresolvedPaths } = listing({
    components: { pathItems },
    paths,
  });
  expect(unresolvedPaths).toEqual([]);
  expect(operations.map((operation) => operation.path)).toEqual(
    Object.keys(paths),
  );
  expect(httpDraft(operations.at(-1)!, base)).toBe(
    "GET http://127.0.0.1:4040/api/items/299",
  );
});

test("参照を展開したパラメーターと操作数は文書全体で制限する", () => {
  const exactLimit = openApiSharedParameters(128, 128);
  const expanded = listing(exactLimit);
  expect(expanded.unresolvedPaths).toEqual([]);
  expect(
    expanded.operations.map(({ path, parameters }) => [
      path,
      parameters?.length,
    ]),
  ).toEqual(Object.keys(exactLimit.paths).map((path) => [path, 128]));
  const exceeding = {
    ...exactLimit,
    paths: {
      ...exactLimit.paths,
      "/one-extra-parameter": {
        get: {
          parameters: [
            {
              name: "q",
              in: "query",
              required: true,
              schema: { type: "string" },
            },
          ],
        },
      },
    },
  };
  expect(readOpenApi("openapi.json", JSON.stringify(exceeding))).toEqual({
    kind: "tooComplex",
    limit: "parameters",
  });

  const exactOperationLimit = openApiSharedParameters(2_048, 0);
  expect(
    listing(exactOperationLimit).operations.map(({ path }) => path),
  ).toEqual(Object.keys(exactOperationLimit.paths));
  expect(
    readOpenApi(
      "openapi.json",
      JSON.stringify(openApiSharedParameters(2_049, 0)),
    ),
  ).toEqual({
    kind: "tooComplex",
    limit: "operations",
  });
});

test("参照の追加フィールドを無視し、未入力と明示した空のクエリ値を区別する", () => {
  const { operations } = listing({
    openapi: "3.1.2",
    paths: {
      "/search": {
        get: {
          parameters: [
            { $ref: "#/components/parameters/search", required: false },
          ],
        },
      },
    },
    components: {
      parameters: {
        search: {
          name: "search",
          in: "query",
          required: true,
          schema: { type: "string", enum: ["", "all"] },
        },
      },
    },
  });
  const operation = operations[0];
  expect(httpDraft(operation, base)).toBeUndefined();
  expect(httpDraft(operation, base, [""])).toBe(
    "GET http://127.0.0.1:4040/api/search?search=",
  );
  expect(httpDraft(operation, base, ["all"])).toBe(
    "GET http://127.0.0.1:4040/api/search?search=all",
  );
});

test("パスを省略した仕様やベンダー拡張だけの仕様には操作がない", () => {
  const empty = { kind: "operations", operations: [], unresolvedPaths: [] };
  expect(readOpenApi("openapi.JSON", '\uFEFF{"openapi":"3.1.0"}')).toEqual(
    empty,
  );
  expect(
    readOpenApi("openapi.yml", "openapi: 3.1.0\npaths:\n  x-docs: {get: {}}\n"),
  ).toEqual(empty);
});

test("構文が壊れた JSON と展開量を超えた YAML のアンカーは無効にする", () => {
  expect(readOpenApi("openapi.json", '{"openapi":"3.1.0"')).toEqual({
    kind: "invalid",
  });
  const aliases = [
    "openapi: 3.1.0",
    "x-shared: &shared {get: {}}",
    "paths:",
    ...Array.from({ length: 51 }, (_, index) => `  /item-${index}: *shared`),
  ].join("\n");
  expect(readOpenApi("openapi.yaml", aliases)).toEqual({ kind: "invalid" });
});

test("壊れた参照は一覧に残し、正常な配列参照からは下書きを作れる", () => {
  const { operations, unresolvedPaths } = listing({
    components: {
      "項目~版": [{ get: {} }, "not a path item"],
    },
    paths: {
      "/catalog": { $ref: "#/components/%E9%A0%85%E7%9B%AE~0%E7%89%88/0" },
      "/bad-escape": { $ref: "#/components/%XZ" },
      "/bad-pointer": { $ref: "#/components/項目~2版" },
      "/scalar": { $ref: "#/components/項目~0版/1" },
      "/property-of-scalar": { $ref: "#/components/項目~0版/1/length" },
      "/missing-key": { $ref: "#/components/missing" },
      "/invalid-item": false,
      "/invalid-operation": { get: false, post: {} },
      "/missing-body": { post: { requestBody: { $ref: "#/missing" } } },
      "/optional-body": {
        post: { requestBody: { required: false, content: {} } },
      },
    },
  });
  expect(unresolvedPaths).toEqual([
    "/bad-escape",
    "/bad-pointer",
    "/scalar",
    "/property-of-scalar",
    "/missing-key",
    "/invalid-item",
  ]);
  expect(operations).toEqual([
    { path: "/catalog", method: "GET", parameters: [] },
    { path: "/invalid-operation", method: "GET", problem: "reference" },
    { path: "/invalid-operation", method: "POST", parameters: [] },
    { path: "/missing-body", method: "POST", problem: "reference" },
    { path: "/optional-body", method: "POST", parameters: [] },
  ]);
});

test("未解決のパスも一覧の上限に含め、上限までは失敗箇所を特定できる", () => {
  const paths = Object.fromEntries([
    ["/ok", { get: {} }],
    ...Array.from({ length: 2_047 }, (_, index) => [
      `/unresolved/${index}`,
      { $ref: "#/missing" },
    ]),
  ]);
  const { operations, unresolvedPaths } = listing({ paths });
  expect(operations).toEqual([{ path: "/ok", method: "GET", parameters: [] }]);
  expect(unresolvedPaths).toEqual(Object.keys(paths).slice(1));
  expect(
    readOpenApi(
      "openapi.json",
      JSON.stringify({
        openapi: "3.1.0",
        paths: { ...paths, "/one-more": { $ref: "#/missing" } },
      }),
    ),
  ).toEqual({ kind: "tooComplex", limit: "operations" });
});

const requiredQuery = {
  name: "q",
  in: "query",
  required: true,
  schema: { type: "string" },
};
test.each([
  ["配列以外のパラメーター一覧", "/items", { q: requiredQuery }],
  ["名前がないパラメーター", "/items", [{ ...requiredQuery, name: undefined }]],
  ["空欄の名前", "/items", [{ ...requiredQuery, name: "" }]],
  ["不正なUnicodeの名前", "/items", [{ ...requiredQuery, name: "\uD800" }]],
  [
    "指定場所がないパラメーター",
    "/items",
    [{ ...requiredQuery, in: undefined }],
  ],
  ["未対応の指定場所", "/items", [{ ...requiredQuery, in: "body" }]],
  ["真偽値以外の必須指定", "/items", [{ ...requiredQuery, required: "true" }]],
  ["閉じ括弧がないパス", "/items/{id", []],
  [
    "任意扱いのパス変数",
    "/items/{q}",
    [{ ...requiredQuery, in: "path", required: false }],
  ],
  [
    "対応する変数がパスにない定義",
    "/items/{id}",
    [{ ...requiredQuery, in: "path" }],
  ],
  [
    "別のスキーマを参照するパラメーター",
    "/items",
    [{ ...requiredQuery, schema: { $ref: "#/components/schemas/Query" } }],
  ],
  [
    "配列のパラメーター",
    "/items",
    [
      {
        ...requiredQuery,
        schema: { type: "array", items: { type: "string" } },
      },
    ],
  ],
  [
    "contentによるパラメーター",
    "/items",
    [{ ...requiredQuery, content: { "text/plain": {} } }],
  ],
  ["未対応のstyle", "/items", [{ ...requiredQuery, style: "deepObject" }]],
  [
    "エンコードしないクエリ",
    "/items",
    [{ ...requiredQuery, allowReserved: true }],
  ],
])("%sを手動で入力する必要がある操作として表示する", (_, path, parameters) => {
  const { operations, unresolvedPaths } = listing({
    paths: { [path]: { get: { parameters } } },
  });
  expect(operations).toEqual([{ method: "GET", path, problem: "parameters" }]);
  expect(unresolvedPaths).toEqual([]);
  expect(httpDraft(operations[0], base, ["book"])).toBeUndefined();
});

test("OpenAPI が無視するヘッダーの宣言で公開操作の下書きを妨げない", () => {
  const names = ["Accept", "Content-Type", "AUTHORIZATION"];
  const { operations } = listing({
    paths: {
      "/public": {
        get: {
          parameters: names.map((name) => ({
            name,
            in: "header",
            required: true,
            schema: { type: "string" },
          })),
        },
      },
    },
  });
  expect(operations).toEqual([
    { path: "/public", method: "GET", parameters: [] },
  ]);
  expect(httpDraft(operations[0], base)).toBe(
    "GET http://127.0.0.1:4040/api/public",
  );
});
