import { expect, test } from "vitest";
import { readKtorRoutes } from "./ktorRoutesContract.ts";

test.each([
  "sourceSyntax",
  "tooManyRoutes",
  "pathLimit",
  "trailingSlashPlugin",
  "ambiguousRoot",
])("Kotlin の解析器から %s を受け取ると部分結果を表示しない", (status) => {
  expect(readKtorRoutes(`${status}\n`, 40)).toEqual({ kind: status });
  expect(readKtorRoutes(`${status}\n1\tGET\t/a\n`, 40)).toEqual({
    kind: "invalidOutput",
  });
});

test.each([
  ["未知の状態", "unknown\n"],
  ["数値でない位置", "routes\nabc\tGET\t/a\n"],
  ["本文末尾より外の位置", "routes\n40\tGET\t/a\n"],
  ["開始位置が逆順", "routes\n5\tGET\t/a\n3\tGET\t/b\n"],
  ["宣言位置の重複", "routes\n5\tGET\t/a\n5\tGET\t/b\n"],
  ["既存クライアントにないメソッド", "routes\n2\tTRACE\t/a\n"],
  ["メソッドの欠落", "routes\n2\t\t/a\n"],
  ["パスの欠落", "routes\n2\tGET\n"],
  ["相対パス", "routes\n2\tGET\ta\n"],
  ["パラメーターの重複", "routes\n2\tGET\t/{id}/{id}\n"],
  ["入力先の変わるドット区間", "routes\n2\tGET\t/a/../b\n"],
  ["途中の空区間", "routes\n2\tGET\t/a//b\n"],
  ["不正な UTF-8", "routes\n2\tGET\t/a/%80\n"],
  ["デコードして区間が増えるパス", "routes\n2\tGET\t/a%2Fb\n"],
  ["デコードしてワイルドカードになる区間", "routes\n2\tGET\t/a/%2A\n"],
  ["余分な列", "routes\n2\tGET\t/a\tunexpected\n"],
  ["パス長上限超過", `routes\n2\tGET\t/${"a".repeat(4096)}\n`],
])("解析結果の%sを検出したらルートを返さない", (_, output) => {
  expect(readKtorRoutes(output, 40)).toEqual({ kind: "invalidOutput" });
});

test("256 件目まで返し、257 件目を受け取ったときは全部を破棄する", () => {
  const rows = Array.from(
    { length: 256 },
    (_, offset) => `${offset}\tGET\t/route-${offset}`,
  );
  const body = ["routes", ...rows].join("\n");
  expect(readKtorRoutes(body + "\n", 260)).toMatchObject({
    kind: "routes",
    routes: rows.map((_, offset) => ({
      offset,
      method: "GET",
      path: `/route-${offset}`,
    })),
  });
  expect(readKtorRoutes(`${body}\n256\tGET\t/last\n`, 260)).toEqual({
    kind: "invalidOutput",
  });
});
