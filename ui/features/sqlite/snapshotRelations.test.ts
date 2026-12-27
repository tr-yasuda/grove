import init from "sql.js";
import { expect, it } from "vitest";
import { readTable, readTables } from "./snapshotData.ts";
import { readForeignKeys } from "./snapshotRelations.ts";

it("一部の列だけを参照する外部キーも、行と同じ列名で区別できる", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  const prefix = "a".repeat(172);
  const suffix = "z".repeat(60);
  const first = `${prefix}1${suffix}`;
  const second = `${prefix}2${suffix}`;
  database.run(`
    CREATE TABLE parent ("${first}", "${second}" PRIMARY KEY);
    CREATE TABLE child ("part  code", "part code" REFERENCES parent("${second}"));
  `);
  const child = readTable(database, "child");
  const parent = readTable(database, "parent");
  const relation = readForeignKeys(database, ["parent", "child"], 1).outgoing
    .keys[0];

  expect(child.columns[1]).toBe("#2 part code");
  expect(parent.columns[1]).toMatch(/^#2 a/);
  expect(relation.columns).toEqual([
    { from: child.columns[1], to: parent.columns[1] },
  ]);
});

it("複合外部キーをまとめ、参照先の主キーの順序で省略された列を補う", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  database.run(`
    CREATE TABLE ParentCase (region TEXT, code INTEGER, PRIMARY KEY(code, region));
    CREATE TABLE child (
      "part  code" INTEGER, "part code" TEXT, explicit_region TEXT, explicit_code INTEGER,
      FOREIGN KEY ("part  code", "part code") REFERENCES parentcase,
      FOREIGN KEY (explicit_region, explicit_code) REFERENCES ParentCase(region, code)
    );
  `);
  database.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");

  const names = ["ParentCase", "child"];
  const columns = [
    [
      { from: "explicit_region", to: "region" },
      { from: "explicit_code", to: "code" },
    ],
    [
      { from: "part  code", to: "code" },
      { from: "#2 part code", to: "region" },
    ],
  ];
  const outgoing = readForeignKeys(database, names, 1).outgoing.keys;
  expect(outgoing).toHaveLength(2);
  expect(outgoing.map((key) => key.columns)).toEqual(
    expect.arrayContaining(columns),
  );
  expect(
    outgoing.every(
      (key) => key.table.kind === "listed" && key.table.index === 0,
    ),
  ).toBe(true);

  const incoming = readForeignKeys(database, names, 0).incoming.keys;
  expect(incoming).toHaveLength(2);
  expect(incoming.map((key) => key.columns)).toEqual(
    expect.arrayContaining(columns),
  );
  expect(
    incoming.every(
      (key) => key.table.kind === "listed" && key.table.index === 1,
    ),
  ).toBe(true);
});

it("自己参照と欠落・一覧外・閲覧対象外の参照先を区別する", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  database.run(`
    CREATE TABLE "Ä" (id INTEGER PRIMARY KEY);
    CREATE TABLE "ä" (other_id INTEGER PRIMARY KEY);
    CREATE TABLE off_list (id INTEGER PRIMARY KEY);
    CREATE TABLE no_key (value);
    CREATE VIEW report AS SELECT id FROM off_list;
    CREATE TABLE folders (
      id INTEGER PRIMARY KEY,
      parent REFERENCES FOLDERS,
      absent REFERENCES lost,
      hidden REFERENCES OFF_LIST,
      view_id REFERENCES report(id),
      person REFERENCES "ä",
      unresolved REFERENCES no_key
    );
  `);
  database.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");

  const names = ["folders", "no_key", "Ä", "ä"];
  const { outgoing, incoming } = readForeignKeys(database, names, 0);
  expect(outgoing.keys).toHaveLength(6);
  expect(outgoing.keys).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        table: { kind: "self" },
        columns: [{ from: "parent", to: "id" }],
      }),
      expect.objectContaining({
        table: { kind: "missing", label: "lost" },
        columns: [{ from: "absent", to: null }],
      }),
      expect.objectContaining({
        table: { kind: "omitted", label: "off_list" },
        columns: [{ from: "hidden", to: "id" }],
      }),
      expect.objectContaining({
        table: { kind: "unsupported", label: "report" },
        columns: [{ from: "view_id", to: "id" }],
      }),
      expect.objectContaining({
        table: { kind: "listed", index: 3 },
        columns: [{ from: "person", to: "other_id" }],
      }),
      expect.objectContaining({
        table: { kind: "listed", index: 1 },
        columns: [{ from: "unresolved", to: null }],
      }),
    ]),
  );
  expect(incoming.keys.map((key) => key.table)).toEqual([{ kind: "self" }]);
  expect(readForeignKeys(database, names, 2).incoming.keys).toEqual([]);
});

it("外部キーの件数と複合外部キーの列数を別々に制限する", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  const parentColumns = Array.from(
    { length: 25 },
    (_, index) => `key_${index}`,
  );
  const childColumns = Array.from(
    { length: 25 },
    (_, index) => `part_${index}`,
  );
  const generatedKeys = Array.from(
    { length: 4_096 },
    () => "FOREIGN KEY (value) REFERENCES parent(id)",
  );
  database.run(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE many (value, ${generatedKeys.join(", ")});
    CREATE TABLE wide (${parentColumns.join(", ")}, PRIMARY KEY(${parentColumns.join(", ")}));
    CREATE TABLE detail (${childColumns.join(", ")}, FOREIGN KEY (${childColumns.join(", ")}) REFERENCES wide);
  `);
  database.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");

  const names = ["parent", "many", "wide", "detail"];
  const { outgoing } = readForeignKeys(database, names, 1);
  const { incoming } = readForeignKeys(database, names, 0);
  expect(outgoing.keys).toHaveLength(32);
  expect(outgoing.more).toBe(true);
  expect(incoming.keys).toHaveLength(32);
  expect(incoming.more).toBe(true);
  const wide = readForeignKeys(database, names, 3).outgoing;
  expect(wide.more).toBe(false);
  expect(wide.keys).toHaveLength(1);
  expect(wide.keys[0].moreColumns).toBe(true);
  expect(wide.keys[0].columns).toEqual(
    Array.from({ length: 24 }, (_, index) => ({
      from: `part_${index}`,
      to: `key_${index}`,
    })),
  );
});

it("テーブル一覧の上限で外れた参照先を欠落と区別する", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  const tableCount = 132;
  for (let index = 0; index < tableCount; index++) {
    database.run(`CREATE TABLE table_${index} (
      id INTEGER PRIMARY KEY,
      following REFERENCES table_${(index + 1) % tableCount}(id),
      missing REFERENCES dropped_table(id)
    )`);
  }
  database.run(
    "CREATE TABLE pragma_foreign_key_list (value); PRAGMA query_only = ON; PRAGMA trusted_schema = OFF",
  );

  const catalog = readTables(database);
  expect(catalog.names).toHaveLength(128);
  expect(catalog.moreTables).toBe(true);
  const sourceIndex = catalog.names.findIndex((name) => {
    if (!name.startsWith("table_")) return false;
    const following = (Number(name.slice("table_".length)) + 1) % tableCount;
    return !catalog.names.includes(`table_${following}`);
  });
  expect(sourceIndex).toBeGreaterThanOrEqual(0);
  const { outgoing } = readForeignKeys(database, catalog.names, sourceIndex);
  expect(outgoing.keys.map(({ table }) => table.kind).sort()).toEqual([
    "missing",
    "omitted",
  ]);
});

it("一覧外にある長い参照先名は、省略で隠れる相違を識別できる", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  const names = [
    ["east", "blue"],
    ["west", "blue"],
    ["west", "green"],
  ].map(
    ([area, color]) =>
      `${"a".repeat(120)}${area}${"r".repeat(100)}${color}${"z".repeat(120)}`,
  );
  database.exec(`
    ${names.map((name) => `CREATE TABLE "${name}" (id INTEGER PRIMARY KEY);`).join("\n")}
    CREATE TABLE child (
      parent_id INTEGER ${names.map((name) => `REFERENCES "${name}"(id)`).join(" ")}
    );
  `);

  const { outgoing } = readForeignKeys(database, ["child", names[0]], 0);
  expect(outgoing.keys.map(({ table }) => table.kind)).toEqual([
    "omitted",
    "omitted",
    "listed",
  ]);
  const excerpts = outgoing.keys.map(
    ({ parentNameExcerpt }) => parentNameExcerpt,
  );
  expect(excerpts).toEqual([
    expect.stringMatching(/west.*green/u),
    expect.stringMatching(/west.*blue/u),
    expect.stringMatching(/east.*blue/u),
  ]);
});
