import { expect, it } from "vitest";
import { compareKustomizeManifests } from "./manifests.ts";

const config =
  "apiVersion: v1\nkind: ConfigMap\nmetadata: {namespace: testing, name: example}\n";
const opened = "apiVersion: v1\nkind: Secret\nmetadata: {name: example}\n";
function changes(before: string, after: string) {
  const result = compareKustomizeManifests(
    Buffer.from(before),
    Buffer.from(after),
  );
  if (result.kind !== "compared")
    throw Error(`Expected a comparison, received ${result.kind}`);
  return result.changes;
}

it("キーの並びが変わっただけのリソースは変更に含めない", () => {
  expect(
    changes(
      config + "data: {first: value, second: test}\n",
      config + "data: {second: test, first: value}\n",
    ),
  ).toEqual([]);
});

it("同名でも種類や名前空間が変わったときは削除と追加にする", () => {
  expect(
    changes(config + "---\n" + opened, config.replace("testing", "production")),
  ).toEqual([
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      name: "example",
      namespace: "testing",
      status: "removed",
      fields: [],
    },
    {
      apiVersion: "v1",
      kind: "Secret",
      name: "example",
      namespace: "",
      status: "removed",
      fields: [],
    },
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      name: "example",
      namespace: "production",
      status: "added",
      fields: [],
    },
  ]);
});

it("値と Secret のキー名を返さず差分フィールドを JSON Pointer で示す", () => {
  expect(
    changes(
      config +
        "data: {'a/b~c': old-value, obsolete: gone}\n---\n" +
        opened +
        "data: {old-key: secret-value}\n",
      config +
        "data: {'a/b~c': new-value, insert: new-setting}\n---\n" +
        opened +
        "data: {new-key: secret-value}\n",
    ),
  ).toEqual([
    {
      apiVersion: "v1",
      kind: "ConfigMap",
      name: "example",
      namespace: "testing",
      status: "changed",
      fields: ["/data/a~1b~0c", "/data/insert", "/data/obsolete"],
    },
    {
      apiVersion: "v1",
      kind: "Secret",
      name: "example",
      namespace: "",
      status: "changed",
      fields: ["/data"],
    },
  ]);
});

it("64ビットの整数値とコンテナ配列の変更箇所を隠さずに検出する", () => {
  const deployment =
    "apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: web}\nspec:\n  big: NUMBER\n  containers:\n  - name: server\n    image: IMAGE\n";
  expect(
    changes(
      deployment
        .replace("NUMBER", "9223372036854775806")
        .replace("IMAGE", "server:1"),
      deployment
        .replace("NUMBER", "9223372036854775807")
        .replace("IMAGE", "server:2"),
    ),
  ).toEqual([
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      name: "web",
      namespace: "",
      status: "changed",
      fields: ["/spec/big", "/spec/containers/0/image"],
    },
  ]);
});

it.each([
  "{broken:",
  "just a string",
  "{}",
  "kind: Service\nmetadata: {name: test}",
  config + "---\n" + config,
])("解析不能な生成結果を空の差分としない (%#)", (after) => {
  expect(
    compareKustomizeManifests(Buffer.from(config), Buffer.from(after)),
  ).toEqual({ kind: "failed", side: "worktree" });
});

it("生成結果を解釈できない版を指定し、比較自体の上限は版の失敗にしない", () => {
  const valid = Buffer.from(config);
  const invalid = Buffer.from("kind: broken");
  expect(compareKustomizeManifests(invalid, valid)).toEqual({
    kind: "failed",
    side: "base",
  });
  expect(compareKustomizeManifests(valid, invalid)).toEqual({
    kind: "failed",
    side: "worktree",
  });
  const added = Array.from({ length: 301 }, (_, index) =>
    config.replace("name: example", "name: example-" + index),
  ).join("---\n");
  expect(
    compareKustomizeManifests(Buffer.alloc(0), Buffer.from(added)),
  ).toEqual({ kind: "comparisonLimit" });
  const fields = Array.from(
    { length: 101 },
    (_, index) => `  key-${index}: changed\n`,
  ).join("");
  expect(
    compareKustomizeManifests(
      Buffer.from(config + "data: {}\n"),
      Buffer.from(config + "data:\n" + fields),
    ),
  ).toEqual({ kind: "comparisonLimit" });
});

it("長い共通キーが繰り返される差分は件数上限以内でも出力上限で止める", () => {
  const parents = Array.from(
    { length: 6 },
    (_, depth) => " ".repeat(2 + depth * 2) + "x".repeat(900) + ":\n",
  ).join("");
  function manifest(value: string) {
    const fields = Array.from(
      { length: 100 },
      (_, index) => " ".repeat(14) + `key-${index}: ${value}\n`,
    ).join("");
    return Buffer.from(config + "data:\n" + parents + fields);
  }
  expect(
    compareKustomizeManifests(manifest("before"), manifest("after")).kind,
  ).toBe("comparisonLimit");
});

it("個別の差分が小さくても合計が出力上限を超える場合は比較を止める", () => {
  function manifest(value: string) {
    const fields = Array.from(
      { length: 6 },
      (_, index) => "  " + "x".repeat(900) + `-${index}: ${value}\n`,
    ).join("");
    return Buffer.from(
      Array.from(
        { length: 100 },
        (_, index) =>
          config.replace("name: example", "name: example-" + index) +
          "data:\n" +
          fields,
      ).join("---\n"),
    );
  }
  expect(
    compareKustomizeManifests(manifest("before"), manifest("after")).kind,
  ).toBe("comparisonLimit");
});
