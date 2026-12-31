import { expect, test } from "vitest";
import { jdkCompilerAvailable } from "../../../../test/fixtures/jdkCompiler.ts";
import { scanMethodHierarchy } from "./methodScan.ts";

const compilerAvailable = jdkCompilerAvailable();
function source(fileName: string, content: string, version: string) {
  return { fileName, path: `src/main/java/${fileName}`, content, version };
}

test.skipIf(!compilerAvailable)(
  "派生型が親クラスから継承したインターフェースの実装元を返す",
  async () => {
    const contract = source(
      "Contract.java",
      "package demo;\ninterface Contract {\n\tvoid process();\n}\n",
      "contract",
    );
    const base = source(
      "Base.java",
      "package demo;\nclass Base {\n  public void process() {}\n}\n",
      "base",
    );
    const child = source(
      "Child.java",
      "package demo;\nclass Child extends Base implements Contract {}\n",
      "child",
    );
    const result = await scanMethodHierarchy(
      [contract, child, base],
      0,
      contract.content.indexOf("process"),
      new AbortController().signal,
    );
    expect(result).toEqual({
      kind: "methods",
      partial: false,
      selected: {
        name: "demo.Contract",
        signature: "process()",
        abstract: true,
        path: contract.path,
        version: "contract",
        line: 3,
        column: 2,
      },
      ancestors: [],
      descendants: [
        {
          type: {
            name: "demo.Child",
            path: child.path,
            version: "child",
            line: 2,
            column: 1,
          },
          status: "inherited",
          methods: [
            {
              name: "demo.Base",
              signature: "process()",
              abstract: false,
              path: base.path,
              version: "base",
              line: 3,
              column: 3,
            },
          ],
        },
      ],
    });
  },
);

test.skipIf(!compilerAvailable)(
  "型引数を置き換えた上位宣言と下位型をたどり、違う引数型の宣言は混ぜない",
  async () => {
    const contract = source(
      "Contract.java",
      "interface Contract<T> { T process(T value); T process(int value); }",
      "contract",
    );
    const middle = source(
      "Middle.java",
      "abstract class Middle implements Contract<String> { public abstract String process(String value); }",
      "middle",
    );
    const child = source(
      "Child.java",
      "class Child extends Middle { public String process(String value) { return value; } public String process(int value) { return null; } }",
      "child",
    );
    const grandchild = source(
      "Grandchild.java",
      "class Grandchild extends Child {}",
      "grandchild",
    );
    const result = await scanMethodHierarchy(
      [contract, middle, child, grandchild],
      1,
      middle.content.indexOf("process"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(
      result.ancestors.map(({ name, signature }) => [name, signature]),
    ).toEqual([["Contract", "process(T)"]]);
    expect(
      result.descendants.map(({ type, status, methods }) => [
        type.name,
        status,
        methods.map(({ name, signature, abstract }) => [
          name,
          signature,
          abstract,
        ]),
      ]),
    ).toEqual([
      ["Child", "declared", [["Child", "process(java.lang.String)", false]]],
      [
        "Grandchild",
        "inherited",
        [["Child", "process(java.lang.String)", false]],
      ],
    ]);
  },
);

test.skipIf(!compilerAvailable)(
  "抽象宣言の継承と具象型の実装不足を区別し、不正な実装は案内しない",
  async () => {
    const contract = source(
      "Contract.java",
      "interface Contract<T> { T get(T value); }",
      "contract",
    );
    const work = source(
      "Examples.java",
      [
        "abstract class Deferred implements Contract<String> {}",
        "class Missing extends Deferred {}",
        "class Wrong implements Contract<String> { public Integer get(String value) { return null; } }",
        "class Unresolved extends ext.Base implements Contract<String> {}",
        "class Right implements Contract<String> { public String get(String value) { return value; } }",
      ].join("\n"),
      "examples",
    );
    const result = await scanMethodHierarchy(
      [contract, work],
      0,
      contract.content.indexOf("get"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(result.partial).toBe(true);
    expect(
      result.descendants.map(({ type, status, methods }) => [
        type.name,
        status,
        methods.map(({ name, abstract }) => [name, abstract]),
      ]),
    ).toEqual([
      ["Deferred", "inherited", [["Contract", true]]],
      ["Missing", "required", [["Contract", true]]],
      ["Wrong", "unknown", []],
      ["Unresolved", "unknown", []],
      ["Right", "declared", [["Right", false]]],
    ]);
  },
);

test.skipIf(!compilerAvailable)(
  "入れ子の具象型に出た実装不足をその型に結び付ける",
  async () => {
    const contract = source(
      "Contract.java",
      "interface Contract { void run(); }",
      "contract",
    );
    const outer = source(
      "Outer.java",
      [
        "class Outer implements Contract {",
        "  public void run() {}",
        "  @Deprecated",
        "  static class Nested implements Contract {}",
        "}",
      ].join("\n"),
      "outer",
    );
    const result = await scanMethodHierarchy(
      [contract, outer],
      0,
      contract.content.indexOf("run"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(
      result.descendants.map(({ type, status }) => [type.name, status]),
    ).toEqual([
      ["Outer", "declared"],
      ["Outer.Nested", "required"],
    ]);
  },
);

test.skipIf(!compilerAvailable)(
  "デフォルト実装と上書きした抽象宣言を区別する",
  async () => {
    const contract = source(
      "Contract.java",
      "interface Contract { default void run() {} }",
      "contract",
    );
    const implementations = source(
      "Examples.java",
      [
        "interface Specialized extends Contract { default void run() {} }",
        "class Specific implements Specialized {}",
        "class Plain implements Contract {}",
        "abstract class Deferred implements Contract { public abstract void run(); }",
      ].join("\n"),
      "examples",
    );
    const result = await scanMethodHierarchy(
      [contract, implementations],
      0,
      contract.content.indexOf("run"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(result.partial).toBe(false);
    expect(
      result.descendants.map(({ type, status, methods }) => [
        type.name,
        status,
        methods.map(({ name, abstract }) => [name, abstract]),
      ]),
    ).toEqual([
      ["Specialized", "declared", [["Specialized", false]]],
      ["Specific", "inherited", [["Specialized", false]]],
      ["Plain", "inherited", [["Contract", false]]],
      ["Deferred", "declared", [["Deferred", true]]],
    ]);
  },
);

test.skipIf(!compilerAvailable)(
  "解決できない import と同名型を結び付けない",
  async () => {
    const contract = source(
      "Contract.java",
      "package demo; interface Contract { void run(Value value); } class Value {}",
      "contract",
    );
    const wrongContract = source(
      "WrongContract.java",
      "package demo; import ext.Contract; class WrongContract implements Contract { public void run(Value value) {} }",
      "wrong",
    );
    const wrongValue = source(
      "WrongValue.java",
      "package demo; import ext.Value; class WrongValue implements Contract { public void run(Value value) {} }",
      "wrong-value",
    );
    const right = source(
      "Right.java",
      "package demo; class Right implements Contract { public void run(Value value) {} }",
      "right",
    );
    const result = await scanMethodHierarchy(
      [contract, wrongContract, wrongValue, right],
      0,
      contract.content.indexOf("run"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(result.partial).toBe(true);
    expect(
      result.descendants.map(({ type, status }) => [type.name, status]),
    ).toEqual([["demo.Right", "declared"]]);
  },
);

test.skipIf(!compilerAvailable)(
  "別パッケージにある同名の宣言を既定アクセスのメソッドの上書きとして返さない",
  async () => {
    const parent = source(
      "Parent.java",
      "package base; public class Parent { void run() {} }",
      "parent",
    );
    const child = source(
      "Child.java",
      "package derived; class Child extends base.Parent { public void run() {} }",
      "child",
    );
    const result = await scanMethodHierarchy(
      [parent, child],
      0,
      parent.content.indexOf("run"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(result.partial).toBe(false);
    expect(result.descendants).toEqual([]);
  },
);

test
  .skipIf(!compilerAvailable)
  .each(["Example()", "privateMethod", "staticMethod", "bodyCall"])(
  "%s の位置をメソッド階層の起点にしない",
  async (cursor) => {
    const example = source(
      "Example.java",
      "class Example { Example() {} private void privateMethod() {} static void staticMethod() {} void run() { bodyCall(); } void bodyCall() {} }",
      "example",
    );
    const result = await scanMethodHierarchy(
      [example],
      0,
      example.content.indexOf(cursor),
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: "no-method" });
  },
);

test.skipIf(!compilerAvailable)(
  "列挙定数ごとのクラス本体にある実装を列挙型の継承として案内しない",
  async () => {
    const contract = source(
      "Contract.java",
      "interface Contract { void run(); }",
      "contract",
    );
    const examples = source(
      "Examples.java",
      [
        "enum PerConstant implements Contract { A { public void run() {} }, B { public void run() {} } }",
        "enum Shared implements Contract { A, B; public void run() {} }",
      ].join("\n"),
      "examples",
    );
    const result = await scanMethodHierarchy(
      [contract, examples],
      0,
      contract.content.indexOf("run"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(result.partial).toBe(false);
    expect(
      result.descendants.map(({ type, status, methods }) => [
        type.name,
        status,
        methods.map(({ name, abstract }) => [name, abstract]),
      ]),
    ).toEqual([
      ["PerConstant", "outsideScope", []],
      ["Shared", "declared", [["Shared", false]]],
    ]);
  },
);

async function crossPackageMethods(
  fileName: "Parent.java" | "Derived.java" | "OverridingLeaf.java",
) {
  const parent = source(
    "Parent.java",
    [
      "package original;",
      "public class Parent<T> {",
      "  T run(T value) { return value; }",
      "  T run(int value) { return null; }",
      "}",
    ].join("\n"),
    "parent",
  );
  const middle = source(
    "Middle.java",
    "package other; public class Middle extends original.Parent<String> {}",
    "middle",
  );
  const derived = source(
    "Derived.java",
    [
      "package original;",
      "public class Derived extends other.Middle {",
      "  @Override public String run(String value) { return value; }",
      "}",
    ].join("\n"),
    "derived",
  );
  const leaf = source(
    "Leaf.java",
    "package other; public class Leaf extends original.Derived {}",
    "leaf",
  );
  const overridingLeaf = source(
    "OverridingLeaf.java",
    "package other; class OverridingLeaf extends Leaf { @Override public String run(String value) { return value; } }",
    "overriding-leaf",
  );
  const sources = [parent, middle, derived, leaf, overridingLeaf];
  const index = sources.findIndex((file) => file.fileName === fileName);
  const result = await scanMethodHierarchy(
    sources,
    index,
    sources[index].content.indexOf("run"),
    new AbortController().signal,
  );
  if (result.kind !== "methods") throw Error(result.kind);
  expect(result.partial).toBe(false);
  return result;
}

test.skipIf(!compilerAvailable)(
  "別パッケージを経由して宣言元に戻る上書きと、その継承先をたどる",
  async () => {
    const descendants = await crossPackageMethods("Parent.java");
    expect(
      descendants.descendants.map(({ type, status, methods }) => [
        type.name,
        status,
        methods.map(({ name, signature }) => [name, signature]),
      ]),
    ).toEqual([
      [
        "original.Derived",
        "declared",
        [["original.Derived", "run(java.lang.String)"]],
      ],
      [
        "other.Leaf",
        "inherited",
        [["original.Derived", "run(java.lang.String)"]],
      ],
      [
        "other.OverridingLeaf",
        "declared",
        [["other.OverridingLeaf", "run(java.lang.String)"]],
      ],
    ]);
  },
);
test.skipIf(!compilerAvailable)(
  "別パッケージを経由して親クラスの型引数を含む上位宣言をたどる",
  async () => {
    const ancestors = await crossPackageMethods("Derived.java");
    expect(
      ancestors.ancestors.map(({ name, signature }) => [name, signature]),
    ).toEqual([["original.Parent", "run(T)"]]);
  },
);
test.skipIf(!compilerAvailable)(
  "別パッケージを経由して末端の上書きから二つの上位宣言をたどる",
  async () => {
    const leafAncestors = await crossPackageMethods("OverridingLeaf.java");
    expect(
      leafAncestors.ancestors.map(({ name, signature }) => [name, signature]),
    ).toEqual([
      ["original.Parent", "run(T)"],
      ["original.Derived", "run(java.lang.String)"],
    ]);
  },
);

test.skipIf(!compilerAvailable).each([
  ["String toString()", "class Example implements Contract {}"],
  ["int size()", "record Example(int size) implements Contract {}"],
])(
  "実装元が検索範囲外の %s を Java のエラーと区別する",
  async (signature, implementation) => {
    const contract = source(
      "Contract.java",
      "interface Contract { " + signature + "; }",
      "contract",
    );
    const result = await scanMethodHierarchy(
      [contract, source("Example.java", implementation, "example")],
      0,
      contract.content.indexOf(signature),
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: "methods",
      partial: false,
      descendants: [{ status: "outsideScope", methods: [] }],
    });
  },
);

test.skipIf(!compilerAvailable)(
  "親クラスの型引数を置き換えて成立した実装を別パッケージの孫型までたどる",
  async () => {
    const root = source(
      "Root.java",
      [
        "package base;",
        "public abstract class Root<T> {",
        "  abstract void read(T value);",
        "  protected void read(String value) {}",
        "  public void invoke(T value) { read(value); }",
        "}",
      ].join("\n"),
      "root",
    );
    const child = source(
      "Child.java",
      "package base; public class Child extends Root<String> {}",
      "child",
    );
    const leaf = source(
      "Leaf.java",
      "package other; public class Leaf extends base.Child {}",
      "leaf",
    );
    const result = await scanMethodHierarchy(
      [root, child, leaf],
      0,
      root.content.indexOf("read(T"),
      new AbortController().signal,
    );
    if (result.kind !== "methods") throw Error(result.kind);
    expect(result.partial).toBe(false);
    expect(result.selected).toMatchObject({
      name: "base.Root",
      signature: "read(T)",
      abstract: true,
    });
    expect(
      result.descendants.map(({ type, status, methods }) => [
        type.name,
        status,
        methods.map(({ name, signature, abstract, line }) => [
          name,
          signature,
          abstract,
          line,
        ]),
      ]),
    ).toEqual([
      [
        "base.Child",
        "inherited",
        [["base.Root", "read(java.lang.String)", false, 4]],
      ],
      [
        "other.Leaf",
        "inherited",
        [["base.Root", "read(java.lang.String)", false, 4]],
      ],
    ]);
  },
);
