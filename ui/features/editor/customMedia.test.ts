import { expect, it } from "vitest";
import { findCustomMediaDeclarations } from "./customMedia.ts";

function lookup(marked: string) {
  const cursor = marked.indexOf("▏");
  return findCustomMediaDeclarations(
    marked.replace("▏", ""),
    cursor,
  )?.declarations.map(({ offset, preview }) => ({ offset, preview }));
}

it("クエリの各項の名前を、エスケープを解釈して同じ綴りの宣言と照合する", () => {
  const first = String.raw`/*💚*/ @\63 ustom-media --B\72 eak true;`;
  const second = "  @CUSTOM-MEDIA /**/ --Break (width > 40em);";
  const source = [
    first,
    "@custom-media --break false;",
    "@custom-media --Other (orientation: landscape);",
    "@layer responsive {",
    second,
    "}",
    String.raw`@m\65 dia screen and ((/* comment */ --B▏reak) or (color)), (--Other) {`,
    "  p { color: red;",
  ].join("\r\n");
  expect(lookup(source)).toEqual([
    { offset: 24, preview: first.slice(7) },
    { offset: source.indexOf("--Break"), preview: second.trimStart() },
  ]);
  expect(
    lookup(
      source.replace("--B▏reak", "--Break").replace("(--Other)", "(--O▏ther)"),
    ),
  ).toEqual([
    {
      offset: source.indexOf("--Other"),
      preview: "@custom-media --Other (orientation: landscape);",
    },
  ]);
});

it("ハイフンだけの拡張名と参照側でエスケープした名前も照合する", () => {
  expect(
    lookup(String.raw`@custom-media -- true; @media (\2d ▏\2d) {}`),
  ).toEqual([{ offset: 14, preview: "@custom-media -- true;" }]);
});

it.each([
  "/* @media (--br▏eak) {} */",
  'p { content: "@media (--br▏eak) {}"; }',
  "p { --br▏eak: true; }",
  "p { --nested: { @media (--br▏eak) {} }; }",
  "@supports (--br▏eak) {}",
  "@import 'other.css' (--br▏eak);",
  "@media (--br▏eak: 2) {}",
  "@media (--br▏eak > 2) {}",
  "@media (2 < --br▏eak < 5) {}",
  "@media (width: var(--br▏eak)) {}",
  "@media ( foo (--br▏eak)) {}",
  "@media (--unknown) or (foo (--br▏eak)) {}",
  "@media (--break▏) {}",
  "@media (/* --br▏eak */ --break) {}",
  "@media (wid▏th) {}",
  "@media (--br▏eak",
  "@media (--br▏eak) and (",
])("%s の位置はカスタムメディア参照として扱わない", (input) => {
  expect(lookup(`@custom-media --break true;\n${input}`)).toBeUndefined();
});

it("コメント・文字列・カスタムプロパティ・値のない宣言を候補に入れない", () => {
  const source = [
    "/* @custom-media --break true; */",
    'p { content: "@custom-media --break true;"; }',
    "p { --nested: { @custom-media --break true; }; }",
    "@custom-media --break { }",
    '@custom-media "--break" true;',
    "@custom-media --break /**/;",
    "@media (--br▏eak) {}",
  ].join("\n");
  expect(lookup(source)).toEqual([]);
});

it("同名の宣言が多数ある場合は本文順で最初の100件と省略の有無を返す", () => {
  const declarations = Array.from(
    { length: 101 },
    (_, index) => `@custom-media --break (width > ${index}px);`,
  );
  const prefix = declarations.join("\n");
  const source = `${prefix}\n@media (--break) {}`;
  const result = findCustomMediaDeclarations(
    source,
    source.lastIndexOf("--break"),
  );
  expect(result).toMatchObject({
    truncated: true,
    declarations: declarations.slice(0, 100).map((preview) => ({ preview })),
  });
});

it("宣言の抜粋を省略しても参照から元の名前の位置に移動できる", () => {
  const declaration = `@custom-media --break /*${"a".repeat(200)}*/ true;`;
  const source = `${declaration}\n@media (--br▏eak) {}`;
  expect(lookup(source)).toEqual([
    { offset: 14, preview: `${declaration.slice(0, 140)}…` },
  ]);
});

it("カーソルより後ろに別のメディア規則があっても参照が消えない", () => {
  const css =
    "@custom-media --break true; @media (--br▏eak) {} @layer example { @media (color) {} }";
  expect(lookup(css)).toHaveLength(1);
});

it.each([
  "@media nonsense bad, (--br▏eak) {}",
  "@media (--br▏eak), print and {}",
  '@media (test([1, 2], "a,b")), ((--br▏eak) or (color)), print and {}',
])("メディアクエリの別の項に誤りがあっても参照を調べる %s", (rule) => {
  expect(lookup(`@custom-media --break true; ${rule}`)).toHaveLength(1);
});

it.each(["true!", "false true", "print and"])(
  "値 %s の不正な宣言は移動先に含めない",
  (value) => {
    expect(
      lookup(`@custom-media --break ${value}; @media (--br▏eak) {}`),
    ).toEqual([]);
  },
);

it("メディア条件そのものが書きかけの場合は参照として扱わない", () => {
  expect(
    lookup("@custom-media --break true; @media print and (--br▏eak) and {}"),
  ).toBeUndefined();
});

it("判定できない条件が並んでいても正規の論理条件の参照を調べる", () => {
  const source =
    "@custom-media --break true; @media (foo (--ignored)) or (--br▏eak) {}";
  expect(lookup(source)).toHaveLength(1);
});

it.each(["only", "not", "and", "or", "LAYER", "only layer", "not or"])(
  "予約語 %s をメディア型にした条件では移動しない",
  (keyword) => {
    expect(
      lookup(`@custom-media --break true; @media ${keyword} and (--br▏eak) {}`),
    ).toBeUndefined();
  },
);

it("予約語は修飾子として使えても宣言のメディア型としては使えない", () => {
  const source =
    "@custom-media --break layer and (color); @custom-media --break true; @media only screen and (--br▏eak) {}";
  expect(lookup(source)).toEqual([
    {
      offset: source.indexOf("--break", source.indexOf(";") + 1),
      preview: "@custom-media --break true;",
    },
  ]);
});
