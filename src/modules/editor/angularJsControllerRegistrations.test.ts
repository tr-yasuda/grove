import { expect, test } from "vitest";
import { angularJsControllerOffsets } from "./angularJsControllerRegistrations.ts";

function offsets(source: string) {
  return angularJsControllerOffsets(
    "controllers.ts",
    source,
    "OrderController",
  );
}

test("AngularJS のモジュールに登録するリテラル名と位置だけを返す", () => {
  const registrations = [
    'angular.module("app").controller("OrderController", Order);',
    'angular.module("app", []).service("order", Service).controller("OrderController", ["store", Order]);',
    'window.angular.module("app")["controller"](`OrderController`, Order);',
    'globalThis["angular"].module("app").controller("Order\\u0043ontroller", Order);',
    'angular.module("app").controller({ Other: Other, "OrderController": Order });',
    'angular.module("app").controller({ OrderController });',
    'angular.module("app").controller({ ["OrderController"]: Order });',
  ];
  const source = registrations.join("\n");
  expect(offsets(source)).toEqual(
    registrations.map((registration, index) => {
      const position = source.indexOf(registration);
      if (index < 4) return position;
      return (
        position +
        registration.indexOf(
          index === 4
            ? '"OrderController"'
            : index === 5
              ? "OrderController"
              : '["OrderController"]',
        )
      );
    }),
  );
});

test("同じソースで由来を追える AngularJS の import とモジュール変数を見つける", () => {
  const source = `import ng from "angular";
var app = ng.module("orders");
const other = app;
app.controller("OrderController", One);
other.controller("OrderController", Two);
function setup(app: unknown) { app.controller("OrderController", Shadowed); }
{ let app = ng.module("other"); app = unrelated; app.controller("OrderController", Reassigned); }
{ const app = unrelated; app.controller("OrderController", Fake); }
{ fake.controller("OrderController", Fake); const fake = ng.module("before"); }
`;
  expect(offsets(source)).toEqual([
    source.indexOf('app.controller("OrderController", One)'),
    source.indexOf('other.controller("OrderController", Two)'),
  ]);
});

test("同名の引数や import、動的な名前、文字列とコメントを候補から外す", () => {
  const source = `import angular from "another-framework";
angular.module("app").controller("OrderController", Fake);
function setup(window: unknown) { window.angular.module("app").controller("OrderController", Fake); }
{ const globalThis = {}; globalThis.angular.module("app").controller("OrderController", Fake); }
thirdParty.angular.module("app").controller("OrderController", Fake);
globalThis.angular.module("app").controller(name, Fake);
globalThis.angular.module("app").controller("OrderController");
globalThis.angular.module("app").controller("OrderController", ...args);
globalThis.angular.module("app").different().controller("OrderController", Fake);
globalThis.angular.module("app").info().controller("OrderController", Fake);
globalThis.angular.module("app").info(undefined).controller("OrderController", Fake);
globalThis.angular.module().controller("OrderController", Fake);
globalThis.angular.module("app").controller();
globalThis.angular.module("app").controller(OrderController);
globalThis.angular.module("app").controller({ [computed]: Fake });
globalThis.angular.module("app").controller({ OrderController: Invalid() }, Order);
const example = 'globalThis.angular.module("app").controller("OrderController", Fake)';
/* globalThis.angular.module("app").controller("OrderController", Fake); */
`;
  expect(offsets(source)).toEqual([]);
  const dynamic = `with (scope) { angular.module("app").controller("OrderController", Fake); }`;
  expect(
    angularJsControllerOffsets("controllers.js", dynamic, "OrderController"),
  ).toEqual([]);
  expect(
    offsets('angular.module("app").controller("OrderController",'),
  ).toBeUndefined();
});

test("登録される値を決められないキーと型だけの import を候補に含めない", () => {
  const source = `import type ng from "angular";
import * as browserNg from "angular";
ng.module("app").controller("OrderController", Fake);
browserNg.module("app").controller({ OrderController: First, ...override });
browserNg.module("app").controller({ OrderController: First, [override]: Fake });
browserNg.module("app").controller({ OrderController: First, OrderController: Last });
browserNg.module("app").controller({ ...override, OrderController: Known });
`;
  expect(offsets(source)).toEqual([
    source.indexOf("OrderController: Last"),
    source.indexOf("OrderController: Known"),
  ]);
});

test("モジュール情報を書いた後の連鎖を調べ、AngularJS の予約名は候補にしない", () => {
  const source =
    'angular.module("app", []).info({version: "1"}).controller("OrderController", Order)';
  expect(offsets(source)).toEqual([0]);
  for (const reserved of ["hasOwnProperty", "__proto__"])
    expect(
      angularJsControllerOffsets(
        "controllers.js",
        source.replace("OrderController", reserved),
        reserved,
      ),
    ).toEqual([]);
});

test("破壊代入や変数の複数宣言では、初期のモジュールに登録すると判断しない", () => {
  const source = `var app = angular.module("app");
var app;
app.controller("OrderController", First);
let alternate = angular.module("app");
({ alternate } = other);
alternate.controller("OrderController", Second);
let another = angular.module("app");
another++;
another.controller("OrderController", Third);
let never;
never.controller("OrderController", Fourth);
`;
  expect(offsets(source)).toEqual([]);
});

test("名前が分かる別のメソッドやアクセサーが続いても登録を見つける", () => {
  const source = `angular.module("app").controller({ OrderController: Order, OtherController() {}, get label() {}, set label(value) {} });
angular.module("app").controller({ OrderController: Order, OrderController() {} });
angular.module("app").controller({ OrderController: Order, [unknownKey]() {} });
`;
  expect(offsets(source)).toEqual([source.indexOf("OrderController")]);
});

test("モジュールの controller を別名から変更すると他のモジュールの候補だけ残す", () => {
  const source = `const app = angular.module("app", []);
const alias = app;
alias.controller = logger;
app.controller("OrderController", Wrong);
angular.module("app").controller("OrderController", AlsoWrong);
angular.module("other").controller("OrderController", Desired);
const dynamic = angular.module(moduleName);
const dynamicAlias = dynamic;
delete (dynamicAlias["controller"]);
dynamic.controller("OrderController", Removed);
const third = angular.module("third");
({ handler: third.controller } = handlers);
third.controller("OrderController", Replaced);
`;
  for (const path of ["orders.js", "orders.ts"])
    expect(angularJsControllerOffsets(path, source, "OrderController")).toEqual(
      [source.indexOf('angular.module("other").controller')],
    );
});

test.each(["angular", "window.angular", 'globalThis["angular"]'])(
  "AngularJS のグローバルを明示的に書き換える %s から登録候補を作らない",
  (receiver) => {
    const source = `import ng from "angular";
${receiver} = fake;
angular.module("app").controller("OrderController", Fake);
window.angular.module("app").controller("OrderController", Fake);
ng.module("app").controller("OrderController", Angular);
`;
    for (const path of ["orders.js", "orders.ts"])
      expect(
        angularJsControllerOffsets(path, source, "OrderController"),
      ).toEqual([source.indexOf('ng.module("app").controller')]);
  },
);

test("別スコープの AngularJS と同名の変数への代入はブラウザーの登録に影響しない", () => {
  const source = `function patchOther(angular, window) {
  angular = fake;
  window.angular = fake;
}
window.angular.module("app").controller("OrderController", Order);
`;
  expect(
    angularJsControllerOffsets("orders.js", source, "OrderController"),
  ).toEqual([source.lastIndexOf("window.angular.module")]);
});

test("依存配列を渡した同名モジュールは以前の controller 上書きを継承しない", () => {
  const source = `const first = angular.module("app", []);
first.controller = logger;
angular.module("app").controller("OrderController", Hidden);
angular.module("app", []).controller("OrderController", New);
angular.module("app").controller("OrderController", NewLookup);
first.controller("OrderController", HiddenOldAlias);
`;
  expect(
    angularJsControllerOffsets("orders.js", source, "OrderController"),
  ).toEqual([
    source.indexOf('angular.module("app", []).controller'),
    source.lastIndexOf('angular.module("app").controller'),
  ]);
});
