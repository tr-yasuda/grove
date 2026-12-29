import { expect, it } from "vitest";
import { compareChangelogGraphs } from "./compare.ts";
import type { LiquibaseRequest } from "./contract.ts";
import { readChangelogGraph } from "./graph.ts";
import { LiquibaseInputError } from "./inputs.ts";

const root = "app/db/root.xml";
const request: LiquibaseRequest = {
  base: "c".repeat(40),
  changelog: root,
  searchRoot: "app",
};
const xml = (body: string, attributes = "") =>
  `<databaseChangeLog ${attributes}>\n${body}\n</databaseChangeLog>`;
const change = (id: string, body = "", attributes = "") =>
  `<changeSet id="${id}" author="sam" ${attributes}>${body}</changeSet>`;
const direct = (file: string, attributes = "") =>
  `<include file="${file}" ${attributes}/>`;

async function compare(
  before: Record<string, string>,
  after: Record<string, string>,
  override: Partial<LiquibaseRequest> = {},
) {
  const selected = { ...request, ...override };
  const signal = new AbortController().signal;
  const base = await readChangelogGraph(
    "base",
    selected,
    async (path) => before[path],
    signal,
  );
  const worktree = await readChangelogGraph(
    "worktree",
    selected,
    async (path) => after[path],
    signal,
  );
  return compareChangelogGraphs(selected, base, worktree);
}

it("宣言と include を出現順に展開し、挿入や削除と共通 ID の順序変化を区別する", async () => {
  const child = "app/db/steps.xml";
  const included = direct("steps.xml", 'relativeToChangelogFile="true"');
  const before = {
    [root]: xml(
      [change("first"), included, change("last"), change("deleted")].join("\n"),
    ),
    [child]: xml(change("middle")),
  };
  const inserted = {
    ...before,
    [root]: xml(
      [change("added"), change("first"), included, change("last")].join("\n"),
    ),
  };
  expect(await compare(before, inserted)).toMatchObject({
    kind: "compared",
    issues: [],
    changes: [
      { id: "added", status: "added" },
      { id: "deleted", status: "removed" },
    ],
  });
  const after = {
    ...inserted,
    [root]: xml(
      [
        change("added"),
        included,
        change("first", "<sql>SELECT 1;</sql>"),
        change("last"),
      ].join("\n"),
    ),
  };
  expect(await compare(before, after)).toMatchObject({
    kind: "compared",
    issues: [],
    changes: [
      { id: "added", status: "added" },
      {
        id: "middle",
        status: "reordered",
        before: { path: child, line: 2 },
        after: { path: child, line: 2 },
      },
      {
        id: "first",
        status: "changed",
        reordered: true,
        before: { path: root, line: 2 },
        after: { path: root, line: 4 },
      },
      { id: "deleted", status: "removed" },
    ],
  });
});

it("XML から YAML を開き、物理パス・ルート・include・changeset の論理パスを区別する", async () => {
  const child = "app/db/steps.yaml";
  const grandchild = "app/db/nested.yml";
  const childYaml = `databaseChangeLog:
  - logicalFilePath: child-legacy.yaml
  - changeSet:
      id: 001
      author: sam
  - changeSet:
      id: second
      author: sam
      logicalFilePath: specific.yaml
  - include:
      file: nested.yml
      relativeToChangelogFile: true
`;
  const nestedYaml = `databaseChangeLog:
  - changeSet:
      author: sam
      id: nested
`;
  const before = {
    [root]: xml(
      [
        change("direct"),
        direct(
          "db/steps.yaml",
          'logicalFilePath="edge.xml" labelFilter="invalid"',
        ),
      ].join("\n"),
      'logicalFilePath="root-legacy.xml"',
    ),
    [child]: childYaml,
    [grandchild]: nestedYaml,
  };
  const valid: Record<string, string> = {
    ...before,
    [root]: before[root].replace(' labelFilter="invalid"', ""),
  };
  const signal = new AbortController().signal;
  const graph = await readChangelogGraph(
    "base",
    request,
    async (path) => valid[path],
    signal,
  );
  expect(graph.issues).toEqual([]);
  expect(
    [...graph.declarations.values()].map(({ id, logicalPath, location }) => [
      id,
      logicalPath,
      location.path,
      location.line,
    ]),
  ).toEqual([
    ["direct", "root-legacy.xml", root, 2],
    ["1", "child-legacy.yaml", child, 3],
    ["second", "specific.yaml", child, 6],
    ["nested", "child-legacy.yaml", grandchild, 2],
  ]);
  expect(await compare(valid, before)).toMatchObject({
    issues: [{ kind: "unsupported", side: "worktree", line: 3 }],
    changes: [],
  });
  const noOwnPath: Record<string, string> = {
    ...valid,
    [child]: childYaml.replace("  - logicalFilePath: child-legacy.yaml\n", ""),
  };
  const changedGraph = await readChangelogGraph(
    "worktree",
    request,
    async (path) => noOwnPath[path],
    signal,
  );
  expect(
    [...changedGraph.declarations.values()].map(
      ({ logicalPath }) => logicalPath,
    ),
  ).toEqual([
    "root-legacy.xml",
    "edge.xml",
    "specific.yaml",
    "root-legacy.xml",
  ]);
});

it("検索ディレクトリーと changelog 相対の SQL を forward と rollback の両方で照合する", async () => {
  const child = "app/db/steps.yml";
  const source = `databaseChangeLog:
  - changeSet:
      id: some
      author: sam
      changes:
        - sqlFile:
            path: shared/forward.sql
      rollback:
        - sqlFile:
            path: rollback.sql
            relativeToChangelogFile: true
`;
  const before = {
    [root]: xml(direct("db/steps.yml")),
    [child]: source,
    "app/shared/forward.sql": "SELECT 1;",
    "app/db/rollback.sql": "SELECT 2;",
    "app/db/shared/forward.sql": "Decoy for include-relative search",
    "app/rollback.sql": "Decoy for root-relative search",
  };
  for (const path of ["app/shared/forward.sql", "app/db/rollback.sql"]) {
    expect(
      await compare(before, { ...before, [path]: "SELECT 3;" }),
    ).toMatchObject({
      issues: [],
      changes: [
        { id: "some", status: "changed", after: { path: child, line: 2 } },
      ],
    });
  }
  const replacement = { ...before, ["app/rollback.sql"]: "Changed decoy" };
  expect(await compare(before, replacement)).toEqual({
    kind: "compared",
    complete: true,
    preconditionsChanged: false,
    issues: [],
    changes: [],
  });
  const { "app/db/rollback.sql": _deleted, ...noRollback } = before;
  expect(await compare(before, noRollback)).toMatchObject({
    issues: [
      {
        kind: "missingSql",
        side: "worktree",
        path: child,
        line: 9,
        referenced: "app/db/rollback.sql",
      },
    ],
    changes: [],
  });
});

it("親の context・labels・ignore と changelog 全体の preConditions の変更が子に届く", async () => {
  const child = "app/db/child.xml";
  const condition = '<preConditions><dbms type="h2"/></preConditions>';
  const includeBefore = direct(
    "db/child.xml",
    'context="prod" labels="release" ignore="false"',
  );
  const before = {
    [root]: xml(`${condition}\n${includeBefore}`, 'contextFilter="online"'),
    [child]: xml(change("child")),
  };
  for (const [from, to] of [
    ["prod", "test"],
    ["release", "nightly"],
    ['"false"', '"true"'],
    ["online", "offline"],
    ['type="h2"', 'type="postgresql"'],
  ]) {
    expect(
      await compare(before, {
        ...before,
        [root]: before[root].replace(from, to),
      }),
    ).toMatchObject({
      issues: [],
      changes: [{ id: "child", status: "changed" }],
    });
  }
  expect(
    await compare(before, {
      ...before,
      [root]: before[root].replace('context="prod"', 'contextFilter="prod"'),
    }),
  ).toMatchObject({ issues: [], changes: [] });
});

it("重複・循環・参照切れ・対応外を宣言行で示し、全体の変更や順序の確定を避ける", async () => {
  const child = "app/db/child.xml";
  const before = {
    [root]: xml(`${change("one")}\n${change("two")}\n${change("removed")}`),
  };
  const after = {
    [root]: xml(
      [
        change("two"),
        change("one"),
        change("one"),
        direct("db/child.xml"),
        direct("db/missing.xml"),
        '<includeAll path="db/"/>',
        '<property name="schema" value="one"/>',
        change("variable", "<sql>SELECT ${schema};</sql>"),
        direct("db/child.sql"),
      ].join("\n"),
    ),
    [child]: xml(direct("root.xml", 'relativeToChangelogFile="true"')),
  };
  expect(await compare(before, after)).toMatchObject({
    changes: [],
    issues: [
      { kind: "duplicate", line: 4, identity: { id: "one" } },
      { kind: "cycle", path: child, line: 2, referenced: root },
      { kind: "missingInclude", line: 6, referenced: "app/db/missing.xml" },
      { kind: "includeAll", line: 7 },
      { kind: "unsupported", line: 8 },
      { kind: "variable", line: 9 },
      { kind: "unsupported", line: 10 },
    ],
  });
});

it("参照範囲外のパスや URI を読まず、比較元・作業ツリーを独立して解析する", async () => {
  const reads: string[] = [];
  const signal = new AbortController().signal;
  const after = await readChangelogGraph(
    "worktree",
    request,
    async (path) => {
      reads.push(path);
      return xml(
        [
          direct("../../../private.xml", 'relativeToChangelogFile="true"'),
          direct("https://example.com/migrate.xml"),
          direct("db/.git/secret.xml"),
          direct("db/missing.xml", 'relativeToChangelogFile="no"'),
        ].join("\n"),
      );
    },
    signal,
  );
  expect(reads).toEqual([root]);
  expect(after.issues.map(({ kind }) => kind)).toEqual([
    "outsideSearchRoot",
    "unsafePath",
    "unsafePath",
    "syntax",
  ]);
  expect(await compare({}, {}, { searchRoot: "other" })).toMatchObject({
    issues: [
      { kind: "outsideSearchRoot", side: "base" },
      { kind: "outsideSearchRoot", side: "worktree" },
    ],
  });
});

it("件数・深さ・診断の上限を超えた走査を打ち切る", async () => {
  const overCount = xml(
    Array.from({ length: 402 }, (_, index) => change(`c${index}`)).join("\n"),
  );
  const result = await compare({}, { [root]: overCount });
  expect(result).toMatchObject({
    issues: [{ kind: "limit", side: "worktree", line: 402 }],
  });
  expect(result.kind === "compared" && result.changes).toHaveLength(400);
  const deep = Object.fromEntries(
    Array.from({ length: 25 }, (_, index) => [
      `app/${index}.xml`,
      xml(direct(`${index + 1}.xml`)),
    ]),
  );
  expect(await compare({}, deep, { changelog: "app/0.xml" })).toMatchObject({
    changes: [],
    issues: [{ kind: "limit", side: "worktree" }],
  });
  const many = xml(
    Array.from(
      { length: 90 },
      (_, index) => `<includeAll path="${index}"/>`,
    ).join("\n"),
  );
  const warnings = await compare({}, { [root]: many });
  expect(warnings.kind === "compared" && warnings.issues).toHaveLength(81);
  expect(warnings.kind === "compared" && warnings.issues.at(-1)?.kind).toBe(
    "limit",
  );
});

it("片側のルートの追加と削除を示し、両側にない場合はパスを確認できる", async () => {
  expect(await compare({}, {})).toMatchObject({
    changes: [],
    issues: [{ kind: "missingRoot", path: root }],
  });
  expect(await compare({}, { [root]: xml(change("one")) })).toMatchObject({
    issues: [],
    changes: [{ status: "added", id: "one" }],
  });
  expect(await compare({ [root]: xml(change("one")) }, {})).toMatchObject({
    issues: [],
    changes: [{ status: "removed", id: "one" }],
  });
  expect(
    await compare(
      { [root]: xml(change("one")) },
      { [root]: xml(change("one", "", 'logicalFilePath="db/root.xml"')) },
    ),
  ).toMatchObject({ issues: [], changes: [] });
});

it("読み込み途中のファイル変更と取り消しを比較結果に置き換えない", async () => {
  const controller = new AbortController();
  await expect(
    readChangelogGraph(
      "worktree",
      request,
      async () => {
        throw new LiquibaseInputError("inputChanged");
      },
      controller.signal,
    ),
  ).rejects.toThrow("inputChanged");
  await expect(
    readChangelogGraph(
      "worktree",
      request,
      async () => {
        controller.abort();
        throw Error("read interrupted");
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("errorIfMissing が false の未作成ファイルを表示し、既知の順序と削除を比較できる", async () => {
  const optional = direct("db/optional.xml", 'errorIfMissing="false"');
  const before = {
    [root]: xml(
      `${change("first")}\n${optional}\n${change("second")}\n${change("removed")}`,
    ),
  };
  const after = {
    [root]: xml(`${change("second")}\n${optional}\n${change("first")}`),
  };
  expect(await compare(before, after)).toMatchObject({
    complete: true,
    changes: [
      { id: "second", status: "reordered" },
      { id: "first", status: "reordered" },
      { id: "removed", status: "removed" },
    ],
    issues: [
      { kind: "optionalInclude", side: "base" },
      { kind: "optionalInclude", side: "worktree" },
    ],
  });
});

it("YAML マップで記述した SQL の本文と複数の変更を並べ替えた差分を検出する", async () => {
  const yaml = "app/db/root.yaml";
  const changelog = `databaseChangeLog:
  - changeSet:
      id: sql
      author: sam
      changes:
        sqlFile: {path: script.sql}
      rollback:
        sqlFile: {path: undo.sql}
  - changeSet:
      id: multi
      author: sam
      changes:
        - sql: {sql: "SELECT 1;"}
          createTable: {tableName: tbl}
`;
  const original = {
    [yaml]: changelog,
    "app/script.sql": "SELECT 2;",
    "app/undo.sql": "SELECT 3;",
  };
  const updated = {
    ...original,
    "app/undo.sql": "SELECT 4;",
    [yaml]: changelog.replace(
      '        - sql: {sql: "SELECT 1;"}\n          createTable: {tableName: tbl}',
      '        - createTable: {tableName: tbl}\n          sql: {sql: "SELECT 1;"}',
    ),
  };
  expect(await compare(original, updated, { changelog: yaml })).toMatchObject({
    complete: true,
    issues: [],
    changes: [
      { id: "sql", status: "changed" },
      { id: "multi", status: "changed" },
    ],
  });
});

it("XML・YAML で外部 LOB ファイルを使う changeset を診断に載せる", async () => {
  const yaml = "app/db/root.yaml";
  const before = {
    [root]: xml(
      change(
        "xml",
        '<insert tableName="t"><column name="value" valueClobFile="data.txt"/></insert>',
      ),
    ),
    [yaml]: `databaseChangeLog:
  - changeSet:
      id: yaml
      author: sam
      changes:
        - insert:
            tableName: t
            columns:
              - column: {name: value, valueBlobFile: data.txt}
`,
    "app/data.txt": "before",
  };
  for (const changelog of [root, yaml]) {
    expect(
      await compare(
        before,
        { ...before, "app/data.txt": "after" },
        { changelog },
      ),
    ).toMatchObject({
      complete: false,
      changes: [],
      issues: [
        { kind: "unsupported", side: "base" },
        { kind: "unsupported", side: "worktree" },
      ],
    });
  }
});

it("changeset がなくても changelog 全体の前提条件の変更を返す", async () => {
  expect(
    await compare(
      { [root]: xml('<preConditions><dbms type="h2"/></preConditions>') },
      {
        [root]: xml('<preConditions><dbms type="postgresql"/></preConditions>'),
      },
    ),
  ).toMatchObject({
    complete: true,
    preconditionsChanged: true,
    changes: [],
    issues: [],
  });
});

it("巨大な継承条件を changeset ごとの複製にせず、変更を全宣言に反映する", async () => {
  const child = "app/child.xml";
  const inherited = "production".repeat(16_000);
  const declarations = xml(
    Array.from({ length: 300 }, (_, index) => change(`id-${index}`)).join("\n"),
  );
  const before = {
    [root]: xml(direct("child.xml", `contextFilter="${inherited}"`)),
    [child]: declarations,
  };
  const after = {
    ...before,
    [root]: before[root].replace("production", "staging"),
  };
  const loaded = await readChangelogGraph(
    "base",
    request,
    async (path) => (before as Record<string, string>)[path],
    new AbortController().signal,
  );
  expect(loaded.issues).toEqual([]);
  const versions = [...loaded.declarations.values()].map(
    ({ conditions }) => conditions,
  );
  expect(versions).toHaveLength(300);
  expect(new Set(versions).size).toBe(1);
  expect(versions[0]).toHaveLength(64);
  const result = await compare(before, after);
  expect(
    result.kind === "compared" &&
      result.changes.every(({ status }) => status === "changed"),
  ).toBe(true);
  expect(result.kind === "compared" && result.changes).toHaveLength(300);
});

it("空の ID、構成上の変数、解決不能な UTF-8 と過大な参照を表示する", async () => {
  const paths = ["app/db/var.xml", "app/db/binary.xml", "app/db/large.xml"];
  const report = await readChangelogGraph(
    "worktree",
    request,
    async (path) => {
      if (path === root)
        return xml(
          [change(""), ...paths.map((file) => direct(file.slice(4)))].join(
            "\n",
          ),
        );
      if (path === paths[0])
        return xml(change("one"), 'logicalFilePath="${var}"');
      if (path === paths[1]) throw Error("decode failure");
      throw new LiquibaseInputError("limit");
    },
    new AbortController().signal,
  );
  expect(report.issues.map(({ kind }) => kind)).toEqual([
    "syntax",
    "variable",
    "unreadable",
    "limit",
  ]);
  expect(report.declarations.size).toBe(0);
});

it("YAML の changeset 直下と changes 内の変更順を保ち、通常属性の順序は差分にしない", async () => {
  const yaml = "app/db/root.yaml";
  const metadata =
    "      id: direct\n      author: sam\n      runInTransaction: true\n";
  const reorderedMetadata =
    "      runInTransaction: true\n      author: sam\n      id: direct\n";
  const sql = '      sql: {sql: "SELECT 1;"}\n';
  const table =
    "      createTable: {tableName: tbl, columns: [{column: {name: id, type: int}}]}\n";
  const wrapped = '      changes:\n        - sql: {sql: "SELECT 2;"}\n';
  const document = (content: string) => ({
    [yaml]: `databaseChangeLog:\n  - changeSet:\n${content}`,
  });
  const before = document(metadata + sql + table + wrapped);
  expect(
    await compare(before, document(reorderedMetadata + sql + table + wrapped), {
      changelog: yaml,
    }),
  ).toMatchObject({ complete: true, issues: [], changes: [] });
  for (const changed of [
    metadata + table + sql + wrapped,
    metadata + sql + wrapped + table,
  ]) {
    expect(
      await compare(before, document(changed), { changelog: yaml }),
    ).toMatchObject({
      complete: true,
      issues: [],
      changes: [{ id: "direct", status: "changed" }],
    });
  }
});

it("YAML の changeset 直下にある sqlFile の本文と参照切れを確認する", async () => {
  const yaml = "app/db/root.yaml";
  const before = {
    [yaml]: `databaseChangeLog:
  - changeSet:
      id: direct
      author: sam
      sqlFile: {path: local.sql, relativeToChangelogFile: true}
`,
    "app/db/local.sql": "SELECT 1;",
  };
  expect(
    await compare(
      before,
      { ...before, "app/db/local.sql": "SELECT 2;" },
      { changelog: yaml },
    ),
  ).toMatchObject({
    complete: true,
    issues: [],
    changes: [{ id: "direct", status: "changed" }],
  });
  expect(
    await compare(before, { [yaml]: before[yaml] }, { changelog: yaml }),
  ).toMatchObject({
    complete: false,
    changes: [],
    issues: [
      {
        kind: "missingSql",
        side: "worktree",
        path: yaml,
        line: 5,
        referenced: "app/db/local.sql",
      },
    ],
  });
});

it("XML の SQL 内で隣り合う CDATA の間の空白を比較する", async () => {
  const before = {
    [root]: xml(
      change("sql", "<sql><![CDATA[SELECT 'a]]> <![CDATA[b';]]></sql>"),
    ),
  };
  const equivalent = { [root]: xml(change("sql", "<sql>SELECT 'a b';</sql>")) };
  const changed = {
    [root]: xml(
      change("sql", "<sql><![CDATA[SELECT 'a]]>  <![CDATA[b';]]></sql>"),
    ),
  };
  expect(await compare(before, changed)).toMatchObject({
    complete: true,
    issues: [],
    changes: [{ id: "sql", status: "changed" }],
  });
  expect(await compare(before, equivalent)).toMatchObject({
    complete: true,
    issues: [],
    changes: [],
  });
});

it("YAML のネストした前提条件の順を保持し、条件の属性の順序は無視する", async () => {
  const yaml = "app/db/root.yaml";
  const dbms = "              dbms: {type: postgresql}\n";
  const sql = '              sqlCheck: {expectedResult: 1, sql: "SELECT 1"}\n';
  const swappedAttributes =
    '              sqlCheck: {sql: "SELECT 1", expectedResult: 1}\n';
  const declaration = (conditions: string) => ({
    [yaml]: `databaseChangeLog:
  - preConditions:
      - onFail: WARN
      - and:
          - or:
${conditions}  - changeSet: {id: one, author: sam}
`,
  });
  const before = declaration(dbms + sql);
  expect(
    await compare(before, declaration(dbms + swappedAttributes), {
      changelog: yaml,
    }),
  ).toMatchObject({ complete: true, preconditionsChanged: false, changes: [] });
  expect(
    await compare(before, declaration(sql + dbms), { changelog: yaml }),
  ).toMatchObject({
    complete: true,
    preconditionsChanged: true,
    changes: [{ id: "one", status: "changed" }],
  });
});

it("YAML の modifySql で visitor の順を保持し、タグの属性の順序は無視する", async () => {
  const yaml = "app/db/root.yaml";
  const append = "        append: {value: ' /* old */'}\n";
  const replace = "        replace: {replace: old, with: new}\n";
  const attributesReordered = "        replace: {with: new, replace: old}\n";
  const document = (visitors: string) => ({
    [yaml]: `databaseChangeLog:
  - changeSet:
      id: one
      author: sam
      sql: {sql: "SELECT 1;"}
      modifySql:
        applyToRollback: true
${visitors}`,
  });
  const before = document(append + replace);
  expect(
    await compare(before, document(append + attributesReordered), {
      changelog: yaml,
    }),
  ).toMatchObject({ complete: true, issues: [], changes: [] });
  expect(
    await compare(before, document(replace + append), { changelog: yaml }),
  ).toMatchObject({
    complete: true,
    issues: [],
    changes: [{ id: "one", status: "changed" }],
  });
});
