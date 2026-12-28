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
