import { expect, test } from "vitest";
import { customElementRegistrationOffsets } from "./customElementRegistrations.ts";

test("コメント、文字列、正規表現、JSX の本文、別のレジストリーを登録とみなさない", () => {
  const source = [
    `// customElements.define("x-card", Card)`,
    `/* customElements.define("x-card", Card) */`,
    `const example = 'customElements.define("x-card", Card)';`,
    `const snippet = \`customElements.define("x-card", Card)\`;`,
    `const pattern = /customElements.define("x-card", Card)/;`,
    `const exampleTag = <pre>customElements.define("x-card", Card)</pre>;`,
    `registries.customElements.define("x-card", Card);`,
    `customElements.define("x-card", Card, {extends: "div"});`,
    `customElements.define(name, Card);`,
    `customElements.define(\`x-\${suffix}\`, Card);`,
    `customElements.define("x-card-tools", Card);`,
    `customElements.define("X-CARD", Card);`,
    `customElements.define("x-card");`,
    `customElements /* register */ .define(\n  "x\\x2dcard",\n  class extends HTMLElement {},\n);`,
  ].join("\n");
  expect(
    customElementRegistrationOffsets("cards.tsx", source, "x-card"),
  ).toEqual([source.indexOf("customElements /* register */")]);
});

test("インポート、引数、変数に隠されたレジストリーは候補から外す", () => {
  const source = [
    `import { customElements, window as alternate } from "./registry";`,
    `customElements.define("x-card", Imported);`,
    `alternate.customElements.define("x-card", Alternate);`,
    `function register(window: Window) { window.customElements.define("x-card", Shadowed); }`,
    `{ const globalThis = helper(); globalThis.customElements.define("x-card", ShadowedGlobal); }`,
    `window.customElements.define("x-card", WindowCard);`,
    `globalThis.customElements.define(\`x-card\`, GlobalCard);`,
  ].join("\n");
  expect(
    customElementRegistrationOffsets("cards.ts", source, "x-card"),
  ).toEqual([
    source.indexOf('window.customElements.define("x-card", WindowCard)'),
    source.indexOf("globalThis.customElements.define(`x-card`, GlobalCard)"),
  ]);
});

test("同じファイルのレキシカルスコープと動的スコープを区別する", () => {
  const source = [
    `function internal(customElements) { customElements.define("x-card", LocalCard); }`,
    `{ customElements.define("x-card", LocalBeforeDeclaration); const customElements = {}; }`,
    `with (anotherRegistry) { customElements.define("x-card", UnknownCard); }`,
    `customElements["define"](("x-card"), BrowserCard);`,
  ].join("\n");
  expect(
    customElementRegistrationOffsets("register.js", source, "x-card"),
  ).toEqual([source.indexOf('customElements["define"]')]);
});

test("壊れた構文を読み飛ばした場合と該当する登録がない場合を区別する", () => {
  expect(
    customElementRegistrationOffsets(
      "card.ts",
      'customElements.define("x-card",',
      "x-card",
    ),
  ).toBeUndefined();
  expect(customElementRegistrationOffsets("card.ts", "", "x-card")).toEqual([]);
});

test("実行時に消える TypeScript の型注釈をまたいで静的な登録を識別する", () => {
  const source = [
    "export {};",
    "declare const window: Window;",
    `window.customElements!.define("x-card" as const, Card);`,
    `globalThis["customElements"].define(<string>"x-card", CastCard);`,
    `(customElements satisfies CustomElementRegistry).define("x-card" satisfies string, OtherCard);`,
    `customElements[method]("x-card", IndirectCard);`,
    `customElements["define"]("x-card", ...args);`,
  ].join("\n");
  expect(
    customElementRegistrationOffsets("cards.ts", source, "x-card"),
  ).toEqual([
    source.indexOf("window.customElements!"),
    source.indexOf('globalThis["customElements"]'),
    source.indexOf("(customElements satisfies"),
  ]);
});
