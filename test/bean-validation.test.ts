import assert from "node:assert/strict";
import { test } from "vitest";
import { diagnose } from "../src/modules/java/java.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const jdk = jdkCompilerAvailable();
const options = {
  fileName: "Invoice.java",
  locale: "en",
  mode: "bean-validation",
} as const;

test(
  "明示インポートした @Size の範囲が逆転すると Java 本文の注釈位置に診断を返す",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source = [
      "import jakarta.validation.constraints.Size;",
      "class Invoice {",
      "\t/* 🧾 */ @Size(min = 5, max = 2) String description;",
      "}",
    ].join("\r\n");
    assert.deepEqual(await diagnose(source, options), [
      {
        line: 3,
        column: 11,
        message: "@Size min must be less than or equal to max.",
      },
    ]);
  },
);

test(
  "明示インポートから制約を識別し、連続する複数の宣言で同じ注釈を一度表示する",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source = `
import jakarta.validation.constraints.Size;
class Invoice {
  @Size(min = 5, max = 2) String description, item;
  class Line {
    @Size(max = 1, min = 4) String code;
    @unrelated.Size(min = 4, max = 1) String note;
  }
}
`;
    assert.deepEqual(await diagnose(source, options), [
      {
        line: 4,
        column: 3,
        message: "@Size min must be less than or equal to max.",
      },
      {
        line: 6,
        column: 5,
        message: "@Size min must be less than or equal to max.",
      },
    ]);
  },
);

const standardSize = "import jakarta.validation.constraints.Size;\n";
const reversedSize = "@Size(min = 8, max = 3)";
const qualifiedSize = "@jakarta.validation.constraints.Size(min = 8, max = 3)";

test.for([
  {
    condition: "同名の2つの明示インポート",
    source:
      standardSize +
      `import other.Size; class Invoice { ${reversedSize} String text; }`,
  },
  {
    condition: "同名の単独 static インポート",
    source:
      standardSize +
      `import static other.Outer.Size; class Invoice { ${reversedSize} String text; }`,
  },
  {
    condition: "同名の入れ子の独自注釈",
    source:
      standardSize +
      `class Invoice {
      @interface Size { int min(); int max(); }
      ${reversedSize} String text;
    }`,
  },
  {
    condition: "同じパッケージの他ファイルで先頭名が隠れうる修飾名",
    source: `package app; class Invoice { ${qualifiedSize} String text; }`,
  },
  {
    condition: "ワイルドカードだけのインポート",
    source: `import jakarta.validation.constraints.*; class Invoice { ${reversedSize} String text; }`,
  },
  {
    condition: "未解決の親型を持つ宣言",
    source:
      standardSize +
      `class Invoice extends OtherPackageBase { ${reversedSize} String text; }`,
  },
  {
    condition: "上書き可能な合成制約の宣言",
    source:
      standardSize +
      `${reversedSize} @interface ComposedConstraint { int min(); }`,
  },
  {
    condition: "static フィールドと static メソッド",
    source:
      standardSize +
      `class Invoice {
      ${reversedSize} static String field;
      ${reversedSize} static String routine(${reversedSize} String parameter) { return parameter; }
    }`,
  },
  {
    condition: "暗黙に static になるインターフェースの定数",
    source:
      standardSize + `interface Invoice { ${reversedSize} String field = ""; }`,
  },
  {
    condition: "クラスとメソッドの型パラメーター自体",
    source:
      standardSize +
      `class Invoice<${reversedSize} T> {
      <${reversedSize} U> String routine() { return ""; }
    }`,
  },
  {
    condition: "メソッド本体のローカル変数",
    source:
      standardSize +
      `class Invoice { void update() { ${reversedSize} String text; } }`,
  },
])(
  "$condition では標準制約として扱わない",
  { skip: !jdk, timeout: 25_000 },
  async ({ source }) => {
    assert.deepEqual(await diagnose(source, options), []);
  },
);

test(
  "組み込みの個別制約で解釈できる値だけを照合し、有効な境界と外部設定に依存する宣言を残す",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source = String.raw`import jakarta.validation.constraints.Size;
import jakarta.validation.constraints.Digits;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Max;
class Invoice {
  @Size(min = -(1)) String negativeLower;
  @Size(max = +(-1)) String negativeUpper;
  @Size(min = 0x8000_0000) String signedHex;
  @Size(min = 3, max = 3) String sameSize;
  @Size(min = MIN, max = 3) String constant;
  @Size(min = 6L, max = 3) String wrongJavaType;
  @Size(min = 6, max = 3, min = 1) String duplicate;
  @Size(value = 10, min = 6, max = 3) String wrongMember;
  @Size(min = 6, max = 3, groups = Alternate.class) String grouped;
  @Digits(integer = -1, fraction = 2) String negativeInteger;
  @Digits(integer = 2, fraction = -1) String negativeFraction;
  @Digits(integer = 0, fraction = 2) String zeroInteger;
  @DecimalMin("-Infinity") String brokenMinimum;
  @DecimalMin("-1e99") String exponentialMinimum;
  @DecimalMax(value = ("1,00"), inclusive = false) String brokenMaximum;
  @DecimalMax(value = "1.00", inclusive = false) String exclusiveMaximum;
  @Pattern(regexp = "[") String brokenPattern;
  @Pattern(regexp = "\\[") String escapedPattern;
  @Pattern(regexp = "a# [", flags = Pattern.Flag.COMMENTS) String commentsPattern;
  @Pattern(regexp = "[" + SUFFIX) String concatenatedPattern;
  @Min(value = 10, groups = Alternate.class)
  @Max(value = 1, groups = Other.class)
  int differentGroups;
  static { System.exit(37); }
}
`;
    const issues = await diagnose(source, options);
    assert.deepEqual(issues, [
      { line: 9, column: 3, message: "@Size min must not be negative." },
      { line: 10, column: 3, message: "@Size max must not be negative." },
      { line: 11, column: 3, message: "@Size min must not be negative." },
      {
        line: 17,
        column: 3,
        message: "@Size min must be less than or equal to max.",
      },
      { line: 18, column: 3, message: "@Digits integer must not be negative." },
      {
        line: 19,
        column: 3,
        message: "@Digits fraction must not be negative.",
      },
      {
        line: 21,
        column: 3,
        message: "@DecimalMin value must be a valid decimal string.",
      },
      {
        line: 23,
        column: 3,
        message: "@DecimalMax value must be a valid decimal string.",
      },
      {
        line: 25,
        column: 3,
        message: "@Pattern regexp must be a valid Java regular expression.",
      },
    ]);
  },
);

test(
  "Java の構文が壊れた場合は標準制約を報告せず、先に構文エラーの位置を返す",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source =
      standardSize +
      `class Invoice { ${reversedSize} String note;\n  int total = ;\n}`;
    const issues = await diagnose(source, options);
    assert.deepEqual(issues, [
      { line: 3, column: 15, message: "illegal start of expression" },
    ]);
  },
);

test(
  "指摘が100件を超える場合はソース順の100件までを返す",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const declarations = Array.from(
      { length: 99 },
      (_, index) => `  ${reversedSize} String text${index};`,
    );
    const source = [
      standardSize.trimEnd(),
      "class Invoice {",
      ...declarations,
      "  String names(",
      `    ${reversedSize} String description`,
      `  ) ${reversedSize} [] { return null; }`,
      `  ${reversedSize} String additional;`,
      "}",
    ].join("\n");
    assert.deepEqual(
      (await diagnose(source, options)).map(({ line, column }) => [
        line,
        column,
      ]),
      [...Array.from({ length: 99 }, (_, index) => [index + 3, 3]), [103, 5]],
    );
  },
);

test(
  "ローカル型、メソッドの型パラメーター、入れ子の型で別スコープの標準制約を失わない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source = `${standardSize}class Invoice {
  ${reversedSize} String title;
  void local() { class Size {} }
  <Size> void generic(${reversedSize} String argument) {}
  class Custom {
    ${reversedSize} String note;
    @interface Size { int min(); int max(); }
    class Nested { ${reversedSize} String code; }
  }
  class Standard { ${reversedSize} String note; }
}
`;
    assert.deepEqual(
      (await diagnose(source, options)).map(({ line }) => line),
      [3, 11],
    );
  },
);

test(
  "標準制約の反復コンテナーの内側を検査し、独自のコンテナーには進まない",
  { skip: !jdk, timeout: 25_000 },
  async () => {
    const source = `${standardSize}import jakarta.validation.constraints.Size.List;
class Invoice {
  @Size.List({
    @Size(min = 5, max = 2),
    @Size(min = 2, max = 2)
  }) String labels;
  @List(value = @Size(max = -1)) String name;
  @Other({@Size(max = -1)}) String explanation;
  @List(@Other(max = -7)) String mixed;
}
`;
    assert.deepEqual(await diagnose(source, options), [
      {
        line: 5,
        column: 5,
        message: "@Size min must be less than or equal to max.",
      },
      { line: 8, column: 17, message: "@Size max must not be negative." },
    ]);
  },
);
