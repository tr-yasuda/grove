import { expect, test } from "vitest";
import { angularComponents } from "./componentResources.ts";

test("Angular の別名と名前空間を解決し、文字列の相対パスだけを返す", () => {
  const components = angularComponents(
    "src/sales/receipt.ts",
    `import { Component as C } from '@angular/core';
import * as core from '@angular/core';
import { Component } from 'angular';
@Component({templateUrl: './ignored.html'}) class AngularJs {}
@C({templateUrl: '../views/receipt.html', styleUrls: ['./receipt.scss', './extra.css']})
export class Receipt {}
@core.Component({styleUrl: 'print.css', template: '<p>Hello</p>'}) class Print {}
`,
  );
  expect(
    components.map(({ offset: _offset, ...component }) => component),
  ).toEqual([
    {
      name: "Receipt",
      resources: [
        { kind: "template", path: "src/views/receipt.html" },
        { kind: "style", path: "src/sales/receipt.scss" },
        { kind: "style", path: "src/sales/extra.css" },
      ],
      unresolved: false,
    },
    {
      name: "Print",
      resources: [{ kind: "style", path: "src/sales/print.css" }],
      unresolved: false,
    },
  ]);
});

test("宣言が上書きされ得るメタデータからリンクを確定しない", () => {
  const components = angularComponents(
    "src/receipt.ts",
    `import { Component } from '@angular/core';
@Component({ templateUrl: './wrong.html', ...metadata }) class Spread {}
@Component({ templateUrl: './wrong.html', [key]: value }) class Computed {}
@Component({ styleUrls: '../outside.css', templateUrl: '../../outside.html' }) class Invalid {}
`,
  );
  expect(
    components.map(({ resources, unresolved }) => ({ resources, unresolved })),
  ).toEqual(
    ["Spread", "Computed", "Invalid"].map(() => ({
      resources: [],
      unresolved: true,
    })),
  );
});

test("export 後のデコレーターとコンストラクターの注入を解析する", () => {
  const [component] = angularComponents(
    "receipt.ts",
    `import { Component, Inject } from '@angular/core';
export @Component({templateUrl: './view.html'}) class Receipt {
  constructor(@Inject(TOKEN) value: string) {}
}`,
  );
  expect(component?.resources).toEqual([
    { kind: "template", path: "view.html" },
  ]);
});

test("型アサーションと satisfies を含む明示パスを解決する", () => {
  const [component] = angularComponents(
    "receipt.ts",
    `import { Component } from '@angular/core';
@Component({ templateUrl: './view.html' as const, styleUrls: ['./single.css' satisfies string] as const } as const)
class Receipt {}`,
  );
  expect(component?.resources).toEqual([
    { kind: "template", path: "view.html" },
    { kind: "style", path: "single.css" },
  ]);
});

test("名前空間の計算アクセスや型専用 import をコンポーネントに数えない", () => {
  const components = angularComponents(
    "receipt.ts",
    `import type { Component as TypeOnly } from '@angular/core';
import { type Component as InlineType } from '@angular/core';
import * as core from '@angular/core';
@TypeOnly({templateUrl: './type.html'}) class Type {}
@InlineType({templateUrl: './inline-type.html'}) class Inline {}
@core['Component']({templateUrl: './computed.html'}) class Computed {}
@core.Component({"templateUrl": \`./receipt.html\`})
export default class {}`,
  );
  expect(
    components.map(({ name, resources, unresolved }) => ({
      name,
      resources,
      unresolved,
    })),
  ).toEqual([
    {
      name: "default",
      resources: [{ kind: "template", path: "receipt.html" }],
      unresolved: false,
    },
  ]);
});

test("同じリソース項目の重複を拒否し、計算が必要な参照と明示的な参照を区別する", () => {
  const components = angularComponents(
    "src/receipt.ts",
    `import { Component } from '@angular/core';
@Component(metadata) class Dynamic {}
@Component({styleUrl: './style.css', styleUrls: ['./new.css']}) class Conflicting {}
@Component({templateUrl: './other.html', templateUrl: './replaced.html'}) class Duplicate {}
@Component({
  get templateUrl() { return './getter.html'; },
  styleUrls: ['./local.css', \`./\${name}.css\`, '/absolute.css', 'https://example.test/style.css', ...extra]
}) class Partial {}`,
  );
  expect(
    components.map(({ name, resources, unresolved }) => ({
      name,
      resources,
      unresolved,
    })),
  ).toEqual([
    { name: "Dynamic", resources: [], unresolved: true },
    { name: "Conflicting", resources: [], unresolved: true },
    { name: "Duplicate", resources: [], unresolved: true },
    {
      name: "Partial",
      resources: [{ kind: "style", path: "src/local.css" }],
      unresolved: true,
    },
  ]);
});
