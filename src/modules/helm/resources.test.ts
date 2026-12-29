import { expect, it } from "vitest";
import {
  changesBetweenHelmResources as resourceChanges,
  helmResources,
} from "./resources.ts";

function changesBetweenHelmResources(
  ...resources: Parameters<typeof resourceChanges>
) {
  return [...resourceChanges(...resources)];
}

function read(source: string) {
  const result = helmResources(Buffer.from(source));
  expect(result.kind).toBe("resources");
  if (result.kind !== "resources") throw Error(result.kind);
  return result.resources;
}

it("グループ・種類・名前空間・名前で照合し、文書順とキー順だけの差を除く", () => {
  const before = read(`
apiVersion: apps/v1
kind: Deployment
metadata: {name: shared, namespace: east}
spec: {replicas: 1, template: {metadata: {labels: {app: example}}}}
---
apiVersion: same.example/v1
kind: Deployment
metadata: {namespace: east, name: shared}
---
apiVersion: v1
kind: ConfigMap
metadata: {name: shared}
data: {one: "1", two: example}
---
apiVersion: v1
kind: Secret
metadata: {name: removed, namespace: east}
stringData: {token: secret-marker}
`);
  const after = read(`
# 文書の順序は比較に使わない
apiVersion: v1
kind: ConfigMap
metadata: {name: shared}
data: {two: example, one: "1"}
---
apiVersion: v1
kind: Secret
metadata: {name: added, namespace: east}
stringData: {token: other-secret-marker}
---
apiVersion: apps/v1beta1
kind: Deployment
metadata: {namespace: east, name: shared}
spec: {template: {metadata: {labels: {app: example}}}, replicas: 1}
---
apiVersion: same.example/v1
kind: Deployment
metadata: {namespace: west, name: shared}
`);
  expect(changesBetweenHelmResources(before, after)).toEqual([
    {
      change: "added",
      group: "",
      kind: "Secret",
      namespace: "east",
      name: "added",
    },
    {
      change: "removed",
      group: "",
      kind: "Secret",
      namespace: "east",
      name: "removed",
    },
    {
      change: "changed",
      group: "apps",
      kind: "Deployment",
      namespace: "east",
      name: "shared",
    },
    {
      change: "removed",
      group: "same.example",
      kind: "Deployment",
      namespace: "east",
      name: "shared",
    },
    {
      change: "added",
      group: "same.example",
      kind: "Deployment",
      namespace: "west",
      name: "shared",
    },
  ]);
});

it("API バージョンが違っても同じグループの重複を拒否する", () => {
  expect(
    helmResources(
      Buffer.from(`
apiVersion: apps/v1
kind: Deployment
metadata: {name: example}
---
apiVersion: apps/v1beta1
kind: Deployment
metadata: {name: example}
`),
    ),
  ).toEqual({ kind: "duplicateResource" });
});

it.each([
  "[unfinished:",
  "one: true\none: false",
  "apiVersion: v1\nkind: Secret\nmetadata: {generateName: names-}",
  "apiVersion: v1\nkind: Secret\nmetadata: {name: 42}",
  "apiVersion: v1\nkind: Secret\nmetadata: {name: names, namespace: []}",

  "apiVersion: v1\nkind: Secret\nmetadata: {name: names}\ndata: {[1, 2]: bad-key}",
  "apiVersion: v1\nkind: List\nitems: {missing: array}",
  "apiVersion: v1\nkind: Secret\nmetadata: {name: names}\ndata: {value: .inf}",
  "apiVersion: v1\nkind: Secret\nmetadata: {name: names}\ndata: &data {cycle: *data}",
])("特定できないリソースを拒否し入力を返さない (%#)", (source) => {
  expect(helmResources(Buffer.from(source))).toEqual({
    kind: "invalidManifest",
  });
});

it("配列順と整数の値の違いが変更として残る", () => {
  const object = (number: string, sequence: string) =>
    read(`
apiVersion: v1
kind: ConfigMap
metadata: {name: exact}
data: {integer: ${number}, sequence: ${sequence}}
`);
  expect(
    changesBetweenHelmResources(
      object("9007199254740992", "[a, b]"),
      object("9007199254740993", "[a, b]"),
    ),
  ).toHaveLength(1);
  expect(
    changesBetweenHelmResources(
      object("9007199254740992", "[a, b]"),
      object("9007199254740992", "[b, a]"),
    ),
  ).toHaveLength(1);
});

it("コメントだけのチャートを空のリソース集合として扱う", () => {
  expect(read("# コメント\n---\n# 空の文書\n").size).toBe(0);
});

it("List の中にあるリソースを個別に照合し外側の包みを数えない", () => {
  const listed = read(`
apiVersion: v1
kind: List
items:
- apiVersion: v1
  kind: ConfigMap
  metadata: {name: listed}
  data: {key: fixture}
`);
  const standalone = read(`
apiVersion: v1
kind: ConfigMap
metadata: {name: listed}
data: {key: fixture}
`);
  expect([...listed.values()].map(({ identity }) => identity)).toEqual([
    { group: "", kind: "ConfigMap", namespace: null, name: "listed" },
  ]);
  expect(changesBetweenHelmResources(listed, standalone)).toEqual([]);
});

it("YAML 1.1 の暗黙型による整数と真偽値の違いを見落とさない", () => {
  const object = (value: string) =>
    read(`
apiVersion: example.com/v1
kind: Example
metadata: {name: example}
spec: {value: ${value}}
`);
  expect(changesBetweenHelmResources(object("012"), object("12"))).toHaveLength(
    1,
  );
  expect(
    changesBetweenHelmResources(object("yes"), object('"yes"')),
  ).toHaveLength(1);
  expect(changesBetweenHelmResources(object("012"), object("10"))).toEqual([]);
  expect(
    changesBetweenHelmResources(object("2026-12-28"), object('"2026-12-28"')),
  ).toEqual([]);
  expect(
    changesBetweenHelmResources(object("1:20"), object("80")),
  ).toHaveLength(1);
});

it("YAML のマージキーを展開しても既存のキーは上書きしない", () => {
  const object = (extra: string) =>
    read(`
apiVersion: example.com/v1
kind: Example
metadata: {name: example}
spec:
  defaults: &defaults { first: 1, second: 2 }
  contents: ${extra}
`);
  expect(
    changesBetweenHelmResources(
      object("{ <<: *defaults, last: 3, second: 22 }"),
      object("{ last: 3, first: 1, second: 22 }"),
    ),
  ).toEqual([]);
});

it("整数と真偽値の YAML キーを Kubernetes に送る JSON のキーとして照合する", () => {
  const object = (keys: string) =>
    read(`
apiVersion: v1
kind: ConfigMap
metadata: {name: keyed}
data: ${keys}
`);
  expect(
    changesBetweenHelmResources(
      object("{1: first, on: enabled, false: disabled}"),
      object('{"1": first, "true": enabled, "false": disabled}'),
    ),
  ).toEqual([]);
  expect(
    changesBetweenHelmResources(
      object("{1: first, on: enabled, false: disabled}"),
      object("{1: second, on: enabled, false: disabled}"),
    ),
  ).toMatchObject([{ change: "changed", name: "keyed" }]);
});

it.each(['{1: a, "1": b}', '{on: a, "true": b}'])(
  "JSON で同じキーになる値を選ばずに比較を止める (%#)",
  (keys) => {
    expect(
      helmResources(
        Buffer.from(`
apiVersion: v1
kind: ConfigMap
metadata: {name: keyed}
data: ${keys}
`),
      ),
    ).toEqual({ kind: "invalidManifest" });
  },
);
