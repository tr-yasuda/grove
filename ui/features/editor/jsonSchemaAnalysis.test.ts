import { describe, expect, it, vi } from "vitest";
import { analyzeJsonSchema } from "./jsonSchemaAnalysis.ts";

describe("JSON Schema の解析", () => {
  it("未保存の JSON で型の異なる値の範囲を返す", async () => {
    const text = '{"🌱": 0, "count": "two"}';
    const result = await analyzeJsonSchema({
      path: "configs/project.json",
      schemaPath: "schemas/rules.json",
      text,
      schema: '{"properties":{"count":{"type":"integer"}}}',
    });

    expect(result.issue).toBeUndefined();
    expect(
      result.diagnostics.map(({ start, end }) => text.slice(start, end)),
    ).toEqual(['"two"']);
  });

  it.each(["0.1", "1e", '"0.10000000000000001"'])(
    "原稿に %s があっても値の入力途中はスキーマ診断を保留して列挙値を補完する",
    async (kind) => {
      const text = `{"kind":${kind},"color": }`;
      const result = await analyzeJsonSchema({
        path: "configs/project.json",
        schemaPath: "schemas/rules.json",
        text,
        offset: text.indexOf("}"),
        schema:
          '{"required":["name"],"properties":{"color":{"enum":["red","blue"]}}}',
      });

      expect(result.issue).toBe("syntax");
      expect(result.diagnostics).toEqual([]);
      const completion = result.completions.find(
        ({ label }) => label === '"red"',
      );
      expect(completion).toBeDefined();
      if (!completion) throw new Error("列挙値の候補がありません。");
      expect(
        text.slice(0, completion.start) +
          completion.insertText +
          text.slice(completion.end),
      ).toBe(`{"kind":${kind},"color": "red"}`);
    },
  );

  it("値の入力途中でも原稿の数値が丸められる場合は補完を止める", async () => {
    const text = '{"kind":0.10000000000000001,"choice": }';
    await expect(
      analyzeJsonSchema({
        path: "configs/project.json",
        schemaPath: "schemas/rules.json",
        text,
        offset: text.indexOf("}"),
        schema: '{"properties":{"choice":{"enum":["red"]}}}',
      }),
    ).resolves.toEqual({ issue: "number", diagnostics: [], completions: [] });
  });

  it("作業先内の相対 $schema が選択と一致すると内部参照を使う", async () => {
    const text = '{"$schema":"../schemas/rules.json", "value":false}';
    const result = await analyzeJsonSchema({
      path: "configs/project.json",
      schemaPath: "schemas/rules.json",
      text,
      schema:
        '{"definitions":{"value":{"enum":[42]}},"properties":{"value":{"$ref":"#/definitions/value"}}}',
    });
    expect(result.issue).toBeUndefined();
    expect(
      result.diagnostics.map(({ start, end }) => text.slice(start, end)),
    ).toEqual(["false"]);
  });

  it.each([
    ["壊れた定義", '{"properties":{"color":{"type":"colour"}}}', "schema"],
    ["不正なパターン", '{"pattern":"["}', "schema"],
    [
      "別ファイル参照",
      '{"properties":{"color":{"enum":["red"]},"other":{"$ref":"other.json"}}}',
      "reference",
    ],
    [
      "外部参照",
      '{"properties":{"color":{"enum":["red"]},"other":{"$ref":"https://example.invalid/schema.json"}}}',
      "reference",
    ],
    [
      "無効なポインター",
      '{"properties":{"color":{"enum":["red"]},"other":{"$ref":"#/missing/child"}}}',
      "reference",
    ],
    [
      "継承された名前への参照",
      '{"properties":{"color":{"enum":["red"]},"other":{"$ref":"#/constructor"}}}',
      "reference",
    ],
    [
      "未対応の版",
      '{"$schema":"https://json-schema.org/draft/2020-12/schema"}',
      "unsupported",
    ],
  ] as const)(
    "%s のスキーマでは部分結果を返さない",
    async (_name, schema, issue) => {
      const text = '{"color": }';
      await expect(
        analyzeJsonSchema({
          path: "configs/project.json",
          schemaPath: "schemas/rules.json",
          text,
          schema,
          offset: text.indexOf("}"),
        }),
      ).resolves.toEqual({ issue, diagnostics: [], completions: [] });
    },
  );

  it.each([
    '{"$schema":"../different.json", "color": }',
    '{"$schema": ,"$schema":"other.json","color": }',
    '{"$schema": ,"$schema":"../schemas/rules.json","color": }',
  ])(
    "選択と両立しないスキーマ宣言は先頭の値が空欄でも競合として扱う（%#）",
    async (text) => {
      await expect(
        analyzeJsonSchema({
          path: "configs/project.json",
          schemaPath: "schemas/rules.json",
          text,
          schema: '{"properties":{"color":{"enum":["red"]}}}',
          offset: text.indexOf("}"),
        }),
      ).resolves.toEqual({
        issue: "conflict",
        diagnostics: [],
        completions: [],
      });
    },
  );
  it("空欄のスキーマ宣言が一つなら別のプロパティを補完できる", async () => {
    const text = '{"$schema": ,"color": }';
    const result = await analyzeJsonSchema({
      path: "configs/project.json",
      schemaPath: "schemas/rules.json",
      text,
      schema: '{"properties":{"color":{"enum":["red"]}}}',
      offset: text.indexOf("}"),
    });
    expect(result.issue).toBe("syntax");
    expect(result.completions.map(({ label }) => label)).toEqual(['"red"']);
  });

  it("スキーマ由来の候補に Monaco が展開する変数を含めない", async () => {
    const text = '{"color": }';
    const result = await analyzeJsonSchema({
      path: "configs/project.json",
      schemaPath: "schemas/rules.json",
      text,
      schema: JSON.stringify({
        properties: {
          color: {
            enum: ["$CLIPBOARD"],
            defaultSnippets: [{ label: "変数", bodyText: '"${CLIPBOARD}"' }],
          },
        },
      }),
      offset: text.indexOf("}"),
    });
    expect(
      result.completions.map(({ label, insertText }) => [label, insertText]),
    ).toEqual([['"$CLIPBOARD"', '"\\$CLIPBOARD"']]);
  });

  it("Draft-07 の参照と同じ位置にある検証キーワードの部分適用を避ける", async () => {
    await expect(
      analyzeJsonSchema({
        path: "config.json",
        schemaPath: "schema.json",
        text: '{"number": 1}',
        schema:
          '{"definitions":{"number":{"type":"number"}},"properties":{"number":{"$ref":"#/definitions/number","minimum":5}}}',
      }),
    ).resolves.toEqual({
      issue: "unsupported",
      diagnostics: [],
      completions: [],
    });
  });

  it("内部参照が指す偽のスキーマでは値を許可しない", async () => {
    const text = '{"number": 10}';
    const result = await analyzeJsonSchema({
      path: "config.json",
      schemaPath: "schema.json",
      text,
      schema:
        '{"definitions":{"never":false},"properties":{"number":{"$ref":"#/definitions/never"}}}',
    });
    expect(result.issue).toBeUndefined();
    expect(
      result.diagnostics.map(({ start, end }) => text.slice(start, end)),
    ).toEqual(["10"]);
  });
});

const base = {
  path: "settings.json",
  schemaPath: "rules.json",
  text: "{}",
  schema: "{}",
};
it.each([
  ["{", "schema"],
  ["null", "schema"],
  ['{"$schema":false}', "schema"],
  ['{"$dynamicRef":"#"}', "unsupported"],
  ['{"properties":{"id":{"$id":"elsewhere"}}}', "unsupported"],
  ['{"$ref":"#/definitions/~9"}', "reference"],
  ['{"$ref":"#/definitions/%XX"}', "reference"],
  [
    '{"$ref":"#/definitions/a/type","definitions":{"a":{"type":"number"}}}',
    "reference",
  ],
  [
    '{"$ref":"#/definitions/a/type/x","definitions":{"a":{"type":"string"}}}',
    "reference",
  ],
  ['{"hasOwnProperty":true}', "schema"],
  ['{"patternProperties":{"[":true}}', "schema"],
])(
  "使えないスキーマで診断や補完の一部だけを返さない（%#）",
  async (schema, issue) => {
    expect(await analyzeJsonSchema({ ...base, schema, offset: 1 })).toEqual({
      issue,
      diagnostics: [],
      completions: [],
    });
  },
);
it.each(["schema", "text"])(
  "%s の解析上限を超える入力を解析しない",
  async (key) => {
    expect(
      (await analyzeJsonSchema({ ...base, [key]: " ".repeat(524289) })).issue,
    ).toBe("limit");
  },
);
it("真偽値スキーマと組み合わせ条件を区別する", async () => {
  for (const schema of [
    "true",
    '{"$ref":"#/definitions/ok","definitions":{"ok":true}}',
  ]) {
    expect(await analyzeJsonSchema({ ...base, schema })).toEqual({
      diagnostics: [],
      completions: [],
    });
  }
  for (const schema of [
    "false",
    '{"allOf":[{"type":"object"},{"required":["name"]}]}',
    '{"patternProperties":{"^addr":{"type":"string"}}}',
  ]) {
    const result = await analyzeJsonSchema({
      ...base,
      schema,
      text: '{"addr":false}',
    });
    expect(result.issue).toBeUndefined();
    expect(result.diagnostics.length).toBeGreaterThan(0);
  }
});
it.each([
  '{"$schema":5}',
  '{"$schema":"http://["}',
  '{"$schema":"rules.json","$schema":"rules.json"}',
])("選択先と照合できない宣言を拒否する（%#）", async (text) => {
  expect((await analyzeJsonSchema({ ...base, text })).issue).toBe("conflict");
});
it("本文の重複したキーを検査成功にしない", async () => {
  expect(
    (await analyzeJsonSchema({ ...base, text: '{"a":1,"a":2}' })).issue,
  ).toBe("syntax");
});
it("外部の識別子と一致したら選択中のローカルファイルだけで検査する", async () => {
  const id = "https://example.invalid/contract.json";
  const result = await analyzeJsonSchema({
    ...base,
    text: JSON.stringify({ $schema: id }),
    schema: JSON.stringify({ $id: id, required: ["user"] }),
  });
  expect(result.issue).toBeUndefined();
  expect(result.diagnostics).toHaveLength(1);
});
it("引用符のある入力途中のキーに対応する絞り込み文字列を返す", async () => {
  const text = '{"re":"east"}';
  const offset = text.indexOf('":');
  const result = await analyzeJsonSchema({
    ...base,
    schema: '{"properties":{"region":{"enum":["east","west"]}}}',
    text,
    offset,
  });
  const completion = result.completions.find(({ label }) => label === "region");
  expect(completion).toMatchObject({
    start: 1,
    end: 5,
    filterText: '"region"',
  });
  expect(text.slice(completion?.start, offset)).toBe('"re');
});

it("キー補完は100件で止め、カーソル位置で挿入できる", async () => {
  const properties = Object.fromEntries(
    Array.from({ length: 105 }, (_, i) => ["property" + i, { type: "string" }]),
  );
  const result = await analyzeJsonSchema({
    ...base,
    schema: JSON.stringify({ properties }),
    offset: 1,
  });
  expect(result.completions).toHaveLength(100);
  expect(result.completions[0]).toMatchObject({
    start: 1,
    end: 1,
    label: "property0",
  });
});

it.each(["property104", "pr104"])(
  "入力中のキー %s に合う候補を先頭100件より後ろからも拾う",
  async (partial) => {
    const properties = Object.fromEntries(
      Array.from({ length: 105 }, (_, i) => [
        "property" + i,
        { type: "string" },
      ]),
    );
    const text = JSON.stringify({ [partial]: "set" });
    const result = await analyzeJsonSchema({
      ...base,
      schema: JSON.stringify({ properties }),
      text,
      offset: text.indexOf('":'),
    });
    expect(result.completions).toHaveLength(100);
    expect(result.incomplete).toBe(true);
    expect(result.completions[0]).toMatchObject({
      label: "property104",
      filterText: '"property104"',
    });
  },
);

it("同じ接頭辞の候補が100件を超えてもキー全体が一致する候補を返す", async () => {
  const properties = Object.fromEntries([
    ...Array.from({ length: 105 }, (_, i) => [
      "region" + i,
      { type: "string" },
    ]),
    ["region", { type: "string" }],
  ]);
  const text = '{"region":"east"}';
  const result = await analyzeJsonSchema({
    ...base,
    schema: JSON.stringify({ properties }),
    text,
    offset: text.indexOf('":'),
  });
  expect(result.completions).toHaveLength(100);
  expect(result.completions[0]?.label).toBe("region");
});

it.each([
  [
    '{"port":"oops"}',
    '{"properties":{"port":{}},"patternProperties":{"^port$":{"type":"integer"}}}',
  ],
  [
    '{"port":"oops"}',
    '{"patternProperties":{"^p":{},"^port$":{"type":"integer"}}}',
  ],
])(
  "同じキーに適用されるパターンを一つも無視しない（%#）",
  async (text, schema) => {
    const result = await analyzeJsonSchema({ ...base, text, schema });
    expect(result.diagnostics.map((d) => text.slice(d.start, d.end))).toContain(
      '"oops"',
    );
  },
);
it.each([
  ["9007199254740992", '{"const":9007199254740993}', "number"],
  ["9007199254740993", '{"const":9007199254740992}', "number"],
  ["{}", '{"type":"number","type":"object"}', "schema"],
])(
  "数値の丸めやキー重複で制約が変わる入力は検査しない（%#）",
  async (text, schema, issue) => {
    expect(
      await analyzeJsonSchema({ ...base, text, schema, offset: 0 }),
    ).toEqual({ issue, diagnostics: [], completions: [] });
  },
);
it("パターンを併用しても、内部参照の制約と追加プロパティの禁止を維持する", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    text: '{"port":"oops","copy":"oops","unused":1,"miniport":2}',
    schema: JSON.stringify({
      properties: { port: {}, copy: { $ref: "#/patternProperties/port" } },
      patternProperties: { port: { type: "integer" } },
      additionalProperties: false,
    }),
  });
  expect(result.diagnostics.map((d) => d.start).sort((a, b) => a - b)).toEqual([
    8, 22, 29,
  ]);
});
it.each([
  ['{"copy": }', '"east"'],
  ['{"zone/~%1":{"color":{"value": }}}', '"east"'],
  ['{"other": }', '"fallback"'],
])(
  "入れ子のパターンと追加プロパティから値を補完する %s",
  async (text, value) => {
    const result = await analyzeJsonSchema({
      ...base,
      text,
      offset: text.indexOf("}"),
      schema: JSON.stringify({
        allOf: [{ title: "Zone settings" }],
        properties: {
          copy: {
            $ref: "#/patternProperties/%5Ezone~1~0%25/patternProperties/%5Ecolor/properties/value",
          },
        },
        patternProperties: {
          "^unused$": {},
          "^zone/~%": {
            allOf: [{ type: "object" }],
            properties: { other: {} },
            patternProperties: {
              "^unused$": {},
              "^color": {
                properties: { value: { enum: ["east"] } },
                patternProperties: { "^fallback": true },
              },
            },
          },
        },
        additionalProperties: { enum: ["fallback"] },
      }),
    });
    expect(result.issue).toBe("syntax");
    expect(result.completions.map(({ label }) => label)).toEqual([value]);
  },
);
it.each([
  [{ "^blocked$": false }, { blocked: true }],
  [{ "^unused$": true, "^blocked$": false }, undefined],
])(
  "分離したパターンで禁止したプロパティに指定のメッセージを出す（%#）",
  async (patternProperties, properties) => {
    const result = await analyzeJsonSchema({
      ...base,
      text: '{"blocked":1}',
      schema: JSON.stringify({
        properties,
        patternProperties,
        errorMessage: "このキーは設定できません。",
      }),
    });
    expect(result.issue).toBeUndefined();
    expect(result.diagnostics.map(({ message }) => message)).toEqual([
      "このキーは設定できません。",
    ]);
  },
);
it("宣言済みのキーと別のパターンにだけ一致した場合、一つの違反を二重に数えない", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    text: '{"port":"oops"}',
    schema:
      '{"properties":{"other":{}},"patternProperties":{"^p":{"type":"integer"}}}',
  });
  expect(result.diagnostics).toHaveLength(1);
});
async function analyzeWithPatternCount(text: string, schema: object) {
  const testPattern = vi.spyOn(RegExp.prototype, "test");
  try {
    const result = await analyzeJsonSchema({
      ...base,
      text,
      schema: JSON.stringify(schema),
    });
    const matches = testPattern.mock.contexts.filter(
      (regex, index) =>
        regex instanceof RegExp &&
        regex.source === "^east$" &&
        testPattern.mock.calls[index]?.[0] === "east",
    ).length;
    return { result, matches };
  } finally {
    testPattern.mockRestore();
  }
}
it.each([
  ["deployment-east", "other"],
  ["deployment-east", "deployment-east"],
  ["deployment-east\n", "deployment-east"],
  ["deployment+.east", "deployment+.east"],
])(
  "入れ子のパターンに参照で到達しても、同じ子に同じ制約を一度だけ適用する（%#）",
  async (name, declaredName) => {
    const text = JSON.stringify({
      [name]: { release: { target: { region: "east" } } },
    });
    const schema = {
      definitions: {
        deployment: {
          properties: {
            release: { allOf: [{ $ref: "#/definitions/release" }] },
          },
        },
        release: {
          properties: { target: true },
          patternProperties: {
            "^target$": { $ref: "#/definitions/destination" },
          },
        },
        destination: { properties: { region: { pattern: "^east$" } } },
      },
      properties: { [declaredName]: {} },
      patternProperties: {
        "^deployment": { $ref: "#/definitions/deployment" },
        east$: { type: "object" },
      },
    };
    expect(await analyzeWithPatternCount(text, schema)).toEqual({
      result: { diagnostics: [], completions: [] },
      matches: 1,
    });
  },
);
it("循環する参照のパターンでも同じ子に同じ制約を一度だけ適用する", async () => {
  const schema = {
    oneOf: [{ $ref: "#/definitions/section" }],
    definitions: {
      section: {
        properties: { region: { pattern: "^east$" } },
        patternProperties: { "^next$": { $ref: "#/definitions/section" } },
      },
    },
  };
  expect(
    await analyzeWithPatternCount(
      '{"next":{"next":{"region":"east"}}}',
      schema,
    ),
  ).toEqual({
    result: { diagnostics: [], completions: [] },
    matches: 1,
  });
});
it("入れ子の oneOf で両方のパターンが一致しても一つの経路で二重評価を重ねない", async () => {
  const text =
    '{"workspace":{"kind":"project","config-local":{"region":"east"}}}';
  const schema = {
    oneOf: [
      {
        properties: { title: {} },
        patternProperties: {
          "^workspace$": {
            oneOf: [
              {
                properties: { kind: { const: "project" } },
                patternProperties: {
                  "^config-": { properties: { region: { pattern: "^east$" } } },
                },
              },
              { const: "disabled" },
            ],
          },
        },
      },
      { const: "disabled" },
    ],
  };
  expect(await analyzeWithPatternCount(text, schema)).toEqual({
    result: { diagnostics: [], completions: [] },
    matches: 2,
  });
});
it("注釈が oneOf の一致数を変えない", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    schema: '{"oneOf":[{"type":"object"},{"type":"object","deprecated":true}]}',
  });
  expect(result.diagnostics).toHaveLength(1);
});
it.each([
  [{ "^region$": { enum: ["east"] } }, undefined],
  [{ "^unused$": {}, "^region$": { enum: ["east"] } }, false],
])(
  "編集中の oneOf では既存の値と両立する分岐から値を補完する（%#）",
  async (patternProperties, additionalProperties) => {
    const text = '{"region":"west","mode": }';
    const schema = JSON.stringify({
      oneOf: [
        {
          required: ["mode"],
          properties: { mode: { enum: ["east mode"] } },
          patternProperties,
          additionalProperties,
        },
        {
          required: ["mode"],
          properties: { mode: { enum: ["west mode"] }, region: true },
        },
      ],
    });
    const result = await analyzeJsonSchema({
      ...base,
      text,
      schema,
      offset: text.indexOf("}"),
    });
    expect(result.issue).toBe("syntax");
    expect(result.completions.map(({ label }) => label)).toEqual([
      '"west mode"',
    ]);
    const [{ start, end, insertText }] = result.completions;
    expect(
      await analyzeJsonSchema({
        ...base,
        text: text.slice(0, start) + insertText + text.slice(end),
        schema,
      }),
    ).toEqual({ diagnostics: [], completions: [] });
  },
);
it.each([
  ["列挙値", { enum: ["east", "south"] }, undefined],
  [
    "同じ値への型条件",
    { enum: ["east", "south"], allOf: [{ type: "string" }] },
    undefined,
  ],
  [
    "内部参照",
    { $ref: "#/definitions/region" },
    { region: { enum: ["east", "south"] } },
  ],
  [
    "アンカーを経由する内部参照",
    { $ref: "#/definitions/region" },
    {
      region: { $ref: "#region-options" },
      options: { $id: "#region-options", enum: ["east", "south"] },
    },
  ],
  [
    "子プロパティの列挙値",
    { properties: { code: { enum: ["east", "south"] } } },
    undefined,
    '{"code":"east"}',
  ],
  [
    "一致しないパターンのある子プロパティの列挙値",
    {
      properties: { code: { enum: ["east", "south"] } },
      patternProperties: { "^custom-": { type: "string" } },
    },
    undefined,
    '{"code":"east"}',
  ],
])(
  "別分岐にも一致するキーがあるときは %s と両立する oneOf の値を補完する",
  async (_, region, definitions, regionJson = '"east"') => {
    const text = `{"region":${regionJson},"other":true,"mode": }`;
    const schema = JSON.stringify({
      definitions,
      oneOf: [
        {
          required: ["mode"],
          properties: { mode: { enum: ["east mode"] } },
          patternProperties: { "^region$": region },
        },
        {
          required: ["mode"],
          properties: {
            mode: { enum: ["west mode"] },
            region: { type: "integer" },
            other: true,
          },
        },
      ],
    });
    const result = await analyzeJsonSchema({
      ...base,
      text,
      schema,
      offset: text.lastIndexOf("}"),
    });
    expect(result.issue).toBe("syntax");
    expect(result.completions.map(({ label }) => label)).toEqual([
      '"east mode"',
    ]);
    const [{ start, end, insertText }] = result.completions;
    expect(
      await analyzeJsonSchema({
        ...base,
        text: text.slice(0, start) + insertText + text.slice(end),
        schema,
      }),
    ).toEqual({ diagnostics: [], completions: [] });
  },
);
it("同じキーにパターンを適用してもキーの候補には properties の既定値を使う", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    offset: 1,
    schema: JSON.stringify({
      properties: { port: { type: "integer", default: 80 } },
      patternProperties: { "^port$": { type: "integer", default: 443 } },
    }),
  });
  const port = result.completions.find(({ label }) => label === "port");
  expect(port?.insertText).toContain("80");
});
it.each([
  ['"east"', { enum: ["east", "south"] }],
  ['{"code":"east"}', { properties: { code: { enum: ["east", "south"] } } }],
  [
    '{"code":"east"}',
    {
      properties: { code: { enum: ["east", "south"] } },
      patternProperties: { "^custom-": { type: "string" } },
    },
  ],
])(
  "未完のキーを補完するときも既存の列挙値に合う oneOf 分岐を選ぶ（%#）",
  async (region, condition) => {
    const text = `{"region":${region},"other":true,"mo"}`;
    const result = await analyzeJsonSchema({
      ...base,
      text,
      offset: text.lastIndexOf('"'),
      schema: JSON.stringify({
        oneOf: [
          {
            required: ["mode-east"],
            properties: { "mode-east": {} },
            patternProperties: { "^region$": condition },
          },
          {
            required: ["mode-west"],
            properties: {
              "mode-west": {},
              region: { type: "integer" },
              other: true,
            },
          },
        ],
      }),
    });
    expect(result.completions.map(({ label }) => label)).toEqual(["mode-east"]);
  },
);
it("空欄の値を補完するときに null を条件式に渡さない", async () => {
  const text = '{"mode": }';
  const schema =
    '{"if":{"const":{"mode":null}},"then":{"properties":{"mode":{"enum":["wrong"]}}},"else":{"properties":{"mode":{"enum":["right"]}}}}';
  const result = await analyzeJsonSchema({
    ...base,
    text,
    schema,
    offset: text.indexOf("}"),
  });
  expect(result.issue).toBe("syntax");
  expect(result.completions.map(({ label }) => label)).toEqual(['"right"']);
  const [{ start, end, insertText }] = result.completions;
  expect(
    await analyzeJsonSchema({
      ...base,
      text: text.slice(0, start) + insertText + text.slice(end),
      schema,
    }),
  ).toEqual({ diagnostics: [], completions: [] });
});
function workspaceModeSchema(eastKey: string, westKey: string) {
  return JSON.stringify({
    oneOf: [
      {
        properties: { title: {} },
        patternProperties: {
          "^workspace$": {
            oneOf: [
              {
                required: [eastKey],
                properties: { [eastKey]: { enum: ["east mode"] } },
                patternProperties: {
                  "^region$": {
                    properties: { code: { enum: ["east", "south"] } },
                    patternProperties: { "^custom-": { type: "string" } },
                  },
                },
              },
              {
                required: [westKey],
                properties: {
                  [westKey]: { enum: ["west mode"] },
                  region: { type: "integer" },
                  other: true,
                },
              },
            ],
          },
        },
      },
      { const: "disabled" },
    ],
  });
}
it("入れ子の oneOf では補完位置の分岐で既存の値に合う候補を選ぶ", async () => {
  const text = '{"workspace":{"region":{"code":"east"},"other":true,"mode": }}';
  const schema = workspaceModeSchema("mode", "mode");
  const result = await analyzeJsonSchema({
    ...base,
    text,
    schema,
    offset: text.indexOf(" }}") + 1,
  });
  expect(result.issue).toBe("syntax");
  expect(result.completions.map(({ label }) => label)).toEqual(['"east mode"']);
  const [{ start, end, insertText }] = result.completions;
  expect(
    await analyzeJsonSchema({
      ...base,
      text: text.slice(0, start) + insertText + text.slice(end),
      schema,
    }),
  ).toEqual({ diagnostics: [], completions: [] });
});
it("入れ子の oneOf では補完位置の分岐で既存の値に合うキーを選ぶ", async () => {
  const text = '{"workspace":{"region":{"code":"east"},"other":true,"mo"}}';
  const result = await analyzeJsonSchema({
    ...base,
    text,
    offset: text.lastIndexOf('"'),
    schema: workspaceModeSchema("mode-east", "mode-west"),
  });
  expect(result.completions.map(({ label }) => label)).toEqual(["mode-east"]);
});
it.each([
  ['{"region":|}', '{"region":"east"}'],
  ['{"region": |,"other":true}', '{"region": "east","other":true}'],
  ['{"region":\n  |}', '{"region":\n  "east"}'],
  ['{"region": |', '{"region": "east"'],
  ['{"region":"ea|","other":true}', '{"region":"east","other":true}', 3, 1],
])(
  "値の補完を原稿の置換範囲に適用できる（%#）",
  async (marked, expected, before = 0, after = 0) => {
    const offset = marked.indexOf("|");
    const text = marked.slice(0, offset) + marked.slice(offset + 1);
    const result = await analyzeJsonSchema({
      ...base,
      text,
      offset,
      schema:
        '{"required":["region"],"properties":{"region":{"enum":["east","west"]}}}',
    });
    const east = result.completions.find(({ label }) => label === '"east"');
    expect(east).toBeDefined();
    if (!east) throw new Error("列挙値の候補がありません。");
    expect(east).toMatchObject({ start: offset - before, end: offset + after });
    expect(
      text.slice(0, east.start) + east.insertText + text.slice(east.end),
    ).toBe(expected);
  },
);
it("原稿の $schema に選択と競合するメタスキーマを補完しない", async () => {
  const text = '{"$schema": }';
  const result = await analyzeJsonSchema({
    ...base,
    text,
    offset: text.indexOf("}"),
  });
  expect(result.completions).toEqual([]);
});
it("解析用に作った条件に元のファイルから参照を解決しない", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    schema:
      '{"properties":{"p":{"$ref":"#/allOf/0/patternProperties/^x"}},"patternProperties":{"^x":{"type":"integer"},"^y":{}}}',
  });
  expect(result.issue).toBe("reference");
});
it("大量の警告をまとめて描画しない", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    text: JSON.stringify(Array(12000).fill("x")),
    schema: '{"items":{"type":"integer"}}',
  });
  expect(result).toEqual({ issue: "limit", diagnostics: [], completions: [] });
});
it.each([
  ["0.003", "100000000000001"],
  ["0.007", "1000000000000001"],
])(
  "小数の倍数検査で正規化後の整数の精度が足りない場合を区別する（%#）",
  async (divisor, text) => {
    const result = await analyzeJsonSchema({
      ...base,
      text,
      schema: `{"multipleOf":${divisor}}`,
    });
    expect(result.issue).toBe("number");
  },
);
it("小数の倍数を正確に比較できる範囲では判定を返す", async () => {
  for (const [text, count] of [
    ["0.12", 0],
    ["0.01", 1],
  ] as const) {
    const result = await analyzeJsonSchema({
      ...base,
      text,
      schema: '{"multipleOf":0.03}',
    });
    expect(result.issue).toBeUndefined();
    expect(result.diagnostics).toHaveLength(count);
  }
});
const decimalChoiceSchema =
  '{"if":{"properties":{"n":{"multipleOf":0.003}}},"then":{"properties":{"choice":{"enum":["multiple"]}}},"else":{"properties":{"choice":{"enum":["different"]}}}}';
it("小数の倍数を判定できない精度の既存値があれば補完を止める", async () => {
  const text = '{"n":100000000000001,"choice": }';
  await expect(
    analyzeJsonSchema({
      ...base,
      text,
      schema: decimalChoiceSchema,
      offset: text.indexOf("}"),
    }),
  ).resolves.toEqual({ issue: "number", diagnostics: [], completions: [] });
});
it.each([
  ["0.006", '"multiple"'],
  ["0.01", '"different"'],
])(
  "未完の本文でも正確に倍数を判定できる %s に対応する分岐から補完する",
  async (n, label) => {
    const text = `{"n":${n},"choice": }`;
    const result = await analyzeJsonSchema({
      ...base,
      text,
      schema: decimalChoiceSchema,
      offset: text.indexOf("}"),
    });
    expect(result.issue).toBe("syntax");
    expect(result.completions.map((candidate) => candidate.label)).toEqual([
      label,
    ]);
  },
);
it("偽の条件を正規化する前に全参照を照合する", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    text: '{"first":1,"second":1}',
    schema:
      '{"properties":{"first":{"$ref":"#/definitions/a/not"},"second":{"$ref":"#/definitions/a"}},"definitions":{"a":false}}',
  });
  expect(result.issue).toBe("reference");
});
it.each([
  ["@schemas/b.json", "./@schemas/b.json"],
  ["é.json", "./%c3%a9.json"],
  ["two words.json", "./two%20words.json"],
])("同じスキーマを指す相対 URI %s を認識する", async (schemaPath, uri) => {
  const result = await analyzeJsonSchema({
    ...base,
    schemaPath,
    text: JSON.stringify({ $schema: uri }),
    schema: '{"required":["value"]}',
  });
  expect(result.issue).toBeUndefined();
  expect(result.diagnostics).toHaveLength(1);
});

it("指数表記がゼロに丸まる原稿を誤診断しない", async () => {
  expect(
    await analyzeJsonSchema({
      ...base,
      text: "1e-500",
      schema: '{"exclusiveMinimum":0}',
    }),
  ).toEqual({ issue: "number", diagnostics: [], completions: [] });
});
it.each(["#/__proto__", "http://json-schema.org/draft-07/schema#"])(
  "組み込みのオブジェクトに解決できても同じスキーマの参照ではない %s を使わない",
  async (ref) => {
    const result = await analyzeJsonSchema({
      ...base,
      schema: JSON.stringify({ properties: { other: { $ref: ref } } }),
    });
    expect(result.issue).toBe("reference");
  },
);
it.each([
  ["1.0", 0],
  ["1.0e2", 0],
  ["1e-1", 1],
  ["null", 0],
  ['"3"', 1],
] as const)("整数の判定を数値表記に依存させない %s", async (text, count) => {
  const result = await analyzeJsonSchema({
    ...base,
    text,
    schema: '{"type":["integer","null"]}',
  });
  expect(result.issue).toBeUndefined();
  expect(result.diagnostics).toHaveLength(count);
});
it("非推奨メッセージも分岐の一致数に含めない", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    schema:
      '{"oneOf":[{"type":"object"},{"type":"object","deprecationMessage":"old"}]}',
  });
  expect(result.diagnostics).toHaveLength(1);
});
it("例示用のオブジェクトを検証済みの条件として参照しない", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    text: '{"x":"a"}',
    schema:
      '{"examples":[{"minLength":"4"}],"properties":{"x":{"$ref":"#/examples/0"}}}',
  });
  expect(result.issue).toBe("reference");
});
it("指数表記の長さ制約も整数に限る", async () => {
  expect(
    (
      await analyzeJsonSchema({
        ...base,
        text: "[0]",
        schema: '{"minItems":1e-7}',
      })
    ).issue,
  ).toBe("schema");
});
it("BOM 付きのスキーマを検査に使える", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    schema: '\uFEFF{"required":["host"]}',
  });
  expect(result.diagnostics).toHaveLength(1);
});
it("制約の真偽値を別のスキーマとして書き換えない", async () => {
  const result = await analyzeJsonSchema({
    ...base,
    text: '{"items":[1,1],"anything":0}',
    schema:
      '{"definitions":{"group":{"type":"array","uniqueItems":true}},"properties":{"items":{"$ref":"#/definitions/group"},"anything":{"$ref":"#/definitions/group/uniqueItems"}}}',
  });
  expect(result.issue).toBe("reference");
});
