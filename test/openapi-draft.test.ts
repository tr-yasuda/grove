import { expect, test } from "vitest";
import { requestAtLine } from "../src/modules/http/request.ts";
import { readOpenApi } from "../ui/features/editor/openApiDocument.ts";
import { openApiDraft } from "../ui/features/editor/openApiDraft.ts";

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
  expect(openApiDraft(operation, base, ["赤/青"])).toBeUndefined();
  const draft = openApiDraft(operation, base, ["赤/青", "在庫 あり&sort=0"]);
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
  expect(openApiDraft(overrides[0], base)).toBe(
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
    operations.flatMap((operation) => openApiDraft(operation, base) ?? []),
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
    expect(openApiDraft(operation, url, ["ok"]), url).toBeUndefined();
  for (const path of unsafePaths)
    expect(openApiDraft(path, base), path.path).toBeUndefined();
  expect(openApiDraft(operation, base, [".."])).toBeUndefined();
  expect(openApiDraft(operation, base, ["%2e."])).toBe(
    "GET http://127.0.0.1:4040/api/%252e.",
  );
  expect(openApiDraft(operation, "http://[::1]:4040", ["/?#@"])).toBe(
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
  expect(openApiDraft(operations[0], "http://localhost/api//", ["123"])).toBe(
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
  expect(openApiDraft(operations.at(-1)!, base)).toBe(
    "GET http://127.0.0.1:4040/api/items/299",
  );
});

test("参照を展開したパラメーターと操作数は文書全体で制限する", () => {
  const parse = (paths: number, parameters: number) =>
    readOpenApi(
      "openapi.json",
      JSON.stringify(openApiSharedParameters(paths, parameters)),
    );
  expect(parse(163, 100)).toMatchObject({ kind: "operations" });
  expect(parse(164, 100)).toEqual({ kind: "tooComplex", limit: "parameters" });
  expect(parse(2_048, 0)).toMatchObject({ kind: "operations" });
  expect(parse(2_049, 0)).toEqual({ kind: "tooComplex", limit: "operations" });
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
  expect(openApiDraft(operation, base)).toBeUndefined();
  expect(openApiDraft(operation, base, [""])).toBe(
    "GET http://127.0.0.1:4040/api/search?search=",
  );
  expect(openApiDraft(operation, base, ["all"])).toBe(
    "GET http://127.0.0.1:4040/api/search?search=all",
  );
});
