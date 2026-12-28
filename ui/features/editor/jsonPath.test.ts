import { describe, expect, it } from "vitest";
import { evaluateJsonPath } from "./jsonPath.ts";

describe("編集中の JSON に対する JSONPath", () => {
  it("フィルターと重複選択の順序を保ち、エスケープされたキーの値の位置を返す", () => {
    const text = String.raw`{
  "orders": [{"id": "other", "pending": false},
    {"\u0069d": "😀", "pending": true}]
}`;
    const result = evaluateJsonPath({
      text,
      expression: "$.orders[?@.pending == true]['id','id']",
    });
    const selection = {
      offset: text.indexOf('"😀"'),
      path: "$['orders'][1]['id']",
      value: '"😀"',
    };
    expect(result).toEqual({ matches: [selection, selection], limited: false });
  });

  it("有効な式でも入れ子の上限を超えた場合は構文エラーと区別する", () => {
    const expression = "$[?" + "(".repeat(32) + "@ == 1" + ")".repeat(32) + "]";
    expect(evaluateJsonPath({ text: "[1]", expression })).toEqual({
      error: "expression-depth",
    });
  });

  it("関数引数の末尾のコンマは拒否し、文字列中のコンマと括弧は評価する", () => {
    expect(
      evaluateJsonPath({ text: '["a"]', expression: "$[?length(@,) == 1]" }),
    ).toEqual({
      error: "query",
    });
    expect(
      evaluateJsonPath({ text: '[",)"]', expression: "$[?@ == ',)']" }),
    ).toEqual({
      matches: [{ offset: 1, path: "$[0]", value: '",)"' }],
      limited: false,
    });
  });

  it("括弧の中でもリテラルと値を返す関数を論理式として使えない", () => {
    const text = '["a"]';
    for (const expression of [
      "$[?(1)]",
      "$[?(null)]",
      "$[?(length(@))]",
      "$[?@ && (1)]",
    ]) {
      expect(evaluateJsonPath({ text, expression })).toEqual({
        error: "query",
      });
    }
    expect(
      evaluateJsonPath({ text, expression: "$[?(length(@) == 1)]" }),
    ).toEqual({
      matches: [{ offset: 1, path: "$[0]", value: '"a"' }],
      limited: false,
    });
  });

  it("同名の継承プロパティを拾わず JSON にあるプロパティの値を返す", () => {
    expect(
      evaluateJsonPath({
        text: '{"__proto__":{"name":"example"}}',
        expression: "$['toString','__proto__'].name",
      }),
    ).toEqual({
      matches: [
        { offset: 21, path: "$['__proto__']['name']", value: '"example"' },
      ],
      limited: false,
    });
  });

  it("オブジェクトの比較では継承したキーを含めず、左右どちらから見ても異なるキーを区別する", () => {
    const text = '[{"a":{"__proto__":{}},"b":{"x":1}}]';
    for (const expression of ["$[?@.a == @.b]", "$[?@.b == @.a]"]) {
      expect(evaluateJsonPath({ text, expression })).toEqual({
        matches: [],
        limited: false,
      });
    }
  });

  it("対応する Unicode スカラー値がない文字を式で使うと構文エラーになる", () => {
    expect(
      evaluateJsonPath({
        text: "{}",
        expression: "$." + String.fromCharCode(0xd800),
      }),
    ).toEqual({ error: "query" });
  });

  it("チルダ、制御文字、引用符のあるキーを再評価できる正規化パスで返す", () => {
    const text = '{"~brand":1,' + JSON.stringify("a\n'\\\"") + ":2}";
    const result = evaluateJsonPath({ text, expression: "$.*" });
    if ("error" in result) throw new Error(result.error);
    expect(result.matches.map(({ path }) => path)).toEqual([
      "$['~brand']",
      String.raw`$['a\n\'\\"']`,
    ]);
    for (const match of result.matches) {
      expect(evaluateJsonPath({ text, expression: match.path })).toEqual({
        matches: [match],
        limited: false,
      });
    }
  });

  it("I-Regexp の ^ と $ を文字として扱い、文字クラスを解釈する", () => {
    const text = '["abc", "^abc$", "c$"]';
    expect(
      evaluateJsonPath({ text, expression: '$[?match(@, "^abc$")]' }),
    ).toEqual({
      matches: [{ offset: 8, path: "$[1]", value: '"^abc$"' }],
      limited: false,
    });
    expect(
      evaluateJsonPath({ text, expression: '$[?search(@, "[^c]$")]' }),
    ).toEqual({ matches: [], limited: false });
  });

  it("I-Regexp のエスケープされたハイフンを文字クラスの内外で評価できる", () => {
    for (const pattern of [String.raw`\-`, String.raw`[\-]`, String.raw`\\-`]) {
      for (const name of ["match", "search"]) {
        const input = pattern.startsWith(String.raw`\\`) ? "\\-" : "-";
        const text = JSON.stringify([input]);
        const expression = `$[?${name}(@, ${JSON.stringify(pattern)})]`;
        expect(evaluateJsonPath({ text, expression })).toEqual({
          matches: [{ offset: 1, path: "$[0]", value: JSON.stringify(input) }],
          limited: false,
        });
      }
    }
  });

  it("I-Regexp の範囲外の Unicode サロゲートカテゴリを評価しない", () => {
    const text = '["a"]';
    for (const name of ["match", "search"]) {
      const pattern = JSON.stringify(String.raw`\P{Cs}`);
      expect(
        evaluateJsonPath({ text, expression: `$[?${name}(@, ${pattern})]` }),
      ).toEqual({ matches: [], limited: false });
    }
  });

  it.each([
    [
      "エスケープを展開すると重複するキー",
      '{"id":1,"\\u0069d":2}',
      "duplicate-key",
    ],
    ["末尾のカンマ", '{"orders":[],}', "json"],
    ["単独のサロゲート", '"\\ud800"', "unicode"],
    [
      "丸めずに読めても安全な整数の範囲外にある値",
      "9007199254740992",
      "document-number",
    ],
    ["安全な整数を超える値", '{"id":9007199254740993}', "document-number"],
    ["入力時に丸められる小数", "0.10000000000000001", "document-number"],
    ["有限範囲を超える値", "1e800", "document-number"],
    ["0 にアンダーフローする値", "1e-400", "document-number"],
    [
      "深く入れ子になった値",
      "[".repeat(10_000) + "0" + "]".repeat(10_000),
      "document-depth",
    ],
    ["本文の長さを超える値", '"'.padEnd(524_289, "a") + '"', "document-limit"],
  ])("%s がある JSON の結果を返さない", (_, text, error) => {
    expect(evaluateJsonPath({ text, expression: "$" })).toEqual({ error });
  });

  it.each(["-0.00E+9", "-0.0012300", "1.2300e-4", "-42", "9007199254740991"])(
    "値の変わらない数値 %s は元の表記と位置を返す",
    (literal) => {
      expect(
        evaluateJsonPath({ text: "[" + literal + "]", expression: "$[0]" }),
      ).toEqual({
        matches: [{ offset: 1, path: "$[0]", value: literal }],
        limited: false,
      });
    },
  );

  it("式の数値が丸められる場合は結果を返さず、名前と文字列内の数字は評価する", () => {
    const text = '[{"id1e300": "1e300", "price": 0.1}]';
    expect(
      evaluateJsonPath({
        text,
        expression: "$[?@.price == 0.10000000000000001]",
      }),
    ).toEqual({ error: "expression-number" });
    expect(
      evaluateJsonPath({ text, expression: "$[?@.price == 1e-400]" }),
    ).toEqual({ error: "expression-number" });
    expect(
      evaluateJsonPath({
        text,
        expression: "$[?@.price == 1.0e-1 && @.id1e300 == '1e300'].price",
      }),
    ).toEqual({
      matches: [{ offset: 31, path: "$[0]['price']", value: "0.1" }],
      limited: false,
    });
  });

  it("結果が100件を超えると先頭100件を返し、100件ちょうどなら全件を返す", () => {
    for (const count of [100, 101]) {
      const text = "[" + Array(count).fill("0").join(",") + "]";
      expect(evaluateJsonPath({ text, expression: "$[*]" })).toEqual({
        matches: Array.from({ length: 100 }, (_, i) => ({
          offset: 1 + i * 2,
          path: `$[${i}]`,
          value: "0",
        })),
        limited: count === 101,
      });
    }
  });

  it("結果がない場合も本文の読み取り上限で評価を打ち切る", () => {
    const text = JSON.stringify(Array(120_000).fill(0));
    expect(evaluateJsonPath({ text, expression: "$[?@ == 1]" })).toEqual({
      error: "work-limit",
    });
  });
});
