import init from "sql.js/dist/sql-wasm-inline.js";
import { afterEach, expect, it, vi } from "vitest";
import type { GroupsReply, GroupsRequest } from "./groups.worker.ts";
import { snapshotTableId } from "./snapshotData.ts";

const sqlite = await init({ useOldExtensionFunctions: false });

function databaseBytes(sql: string) {
  const database = new sqlite.Database();
  try {
    database.exec(sql);
    return new Uint8Array(database.export()).buffer;
  } finally {
    database.close();
  }
}

async function launchGroupsWorker() {
  const scope = {
    onmessage: undefined as
      | ((event: MessageEvent<GroupsRequest>) => Promise<void>)
      | undefined,
    postMessage: vi.fn<(reply: GroupsReply) => void>(),
  };
  vi.stubGlobal("self", scope);
  vi.resetModules();
  await import("./groups.worker.ts");

  return async (data: GroupsRequest) => {
    await scope.onmessage?.(new MessageEvent("message", { data }));
    expect(scope.postMessage).toHaveBeenCalledOnce();
    const [reply] = scope.postMessage.mock.calls[0];
    scope.postMessage.mockClear();
    return reply;
  };
}

afterEach(() => vi.unstubAllGlobals());

it("表示の接頭辞も長さも同じ値を最後のバイトで区別し、選んだ方の行を返す", async () => {
  const send = await launchGroupsWorker();
  const bytes = databaseBytes(`
    CREATE TABLE samples(id INTEGER PRIMARY KEY, value);
    INSERT INTO samples VALUES
      (1, replace(hex(zeroblob(256)), '0', 'A') || 'B'),
      (2, replace(hex(zeroblob(256)), '0', 'A') || 'C');
  `);
  expect(
    await send({
      kind: "openGroups",
      bytes,
      tableIndex: 0,
      tableId: await snapshotTableId("samples"),
    }),
  ).toEqual({ kind: "columns", labels: ["id", "value"] });
  const groups = await send({ kind: "group", column: 1, offset: 0 });
  expect(groups).toMatchObject({
    kind: "groups",
    groups: [
      {
        index: 0,
        value: "A".repeat(512) + "…",
        byteLength: 513,
        matchedRows: 1,
      },
      {
        index: 1,
        value: "A".repeat(512) + "…",
        byteLength: 513,
        matchedRows: 1,
      },
    ],
  });
  for (const [index, hex, id] of [
    [0, "42", "1"],
    [1, "43", "2"],
  ] as const) {
    expect(
      await send({ kind: "valueBytes", column: 1, index, offset: 512 }),
    ).toEqual({
      kind: "valueBytes",
      index,
      offset: 512,
      hex,
    });
    expect(
      await send({ kind: "rows", column: 1, index, offset: 0 }),
    ).toMatchObject({
      kind: "rows",
      table: { rows: [["A".repeat(512) + "…", id]] },
    });
  }
});

it("ROWID の別名が全て列名に使われても、一致行のページと重複行を保つ", async () => {
  const send = await launchGroupsWorker();
  const bytes = databaseBytes(`
    CREATE TABLE samples(rowid, _rowid_, oid, value, marker);
    WITH RECURSIVE sequence(id) AS (
      VALUES(1) UNION ALL SELECT id + 1 FROM sequence WHERE id < 103
    )
    INSERT INTO samples(value, marker)
    SELECT 'match', printf('row%03d', min(id, 101)) FROM sequence ORDER BY id DESC;
    INSERT INTO samples(value, marker) VALUES ('other', 'excluded');
  `);
  expect(
    await send({
      kind: "openGroups",
      bytes,
      tableIndex: 0,
      tableId: await snapshotTableId("samples"),
    }),
  ).toMatchObject({ kind: "columns" });
  expect(await send({ kind: "group", column: 3, offset: 0 })).toMatchObject({
    kind: "groups",
    groups: [
      { index: 0, matchedRows: 103 },
      { index: 1, matchedRows: 1 },
    ],
  });

  for (const [offset, more, markers] of [
    [
      0,
      true,
      Array.from(
        { length: 100 },
        (_, index) => `row${String(index + 1).padStart(3, "0")}`,
      ),
    ],
    [100, false, ["row101", "row101", "row101"]],
    [
      0,
      true,
      Array.from(
        { length: 100 },
        (_, index) => `row${String(index + 1).padStart(3, "0")}`,
      ),
    ],
  ] as const) {
    const reply = await send({ kind: "rows", column: 3, index: 0, offset });
    expect(reply).toMatchObject({
      kind: "rows",
      offset,
      table: {
        columns: ["value", "rowid", "_rowid_", "oid", "marker"],
        moreRows: more,
      },
    });
    if (reply.kind !== "rows") throw Error("一致する行がありません");
    expect(reply.table.rows.map((row) => row[4])).toEqual(markers);
  }
});

it("Worker に渡した表の ID や表示中の列が違う場合は行を返さない", async () => {
  const bytes = databaseBytes(`
    CREATE TABLE a(value);
    CREATE TABLE b(value, note);
    INSERT INTO b VALUES (42, 43);
  `);
  const tableId = await snapshotTableId("b");
  const wrong = await launchGroupsWorker();
  expect(
    await wrong({ kind: "openGroups", bytes, tableIndex: 0, tableId }),
  ).toEqual({ kind: "failed" });

  const send = await launchGroupsWorker();
  expect(
    await send({ kind: "openGroups", bytes, tableIndex: 1, tableId }),
  ).toMatchObject({ kind: "columns" });
  expect(await send({ kind: "group", column: 0, offset: 0 })).toMatchObject({
    kind: "groups",
  });
  expect(await send({ kind: "group", column: 1, offset: 0 })).toMatchObject({
    kind: "groups",
  });
  expect(await send({ kind: "rows", column: 0, index: 0, offset: 0 })).toEqual({
    kind: "failed",
  });
});

it.each([
  ["BLOB", "zeroblob(8150000)", 8_150_000, { bytes: 8_150_000 }, "00"],
  [
    "TEXT",
    "replace(hex(zeroblob(4050000)), '0', 'x')",
    8_100_000,
    "x".repeat(512) + "…",
    "78",
  ],
] as const)(
  "8 MiB 上限に近い %s も SQLite の作業メモリー制限内で集計して開ける",
  async (type, expression, byteLength, value, hexByte) => {
    const bytes = databaseBytes(`
      CREATE TABLE samples(id INTEGER PRIMARY KEY, value);
      INSERT INTO samples VALUES (3, 'short'), (4, ${expression});
    `);
    expect(bytes.byteLength).toBeLessThanOrEqual(8 * 1024 * 1024);
    const send = await launchGroupsWorker();
    expect(
      await send({
        kind: "openGroups",
        bytes,
        tableIndex: 0,
        tableId: await snapshotTableId("samples"),
      }),
    ).toMatchObject({ kind: "columns" });
    const list = await send({ kind: "group", column: 1, offset: 0 });
    if (list.kind !== "groups") throw Error("値ごとの件数がありません");
    const group = list.groups.find((entry) => entry.byteLength === byteLength);
    expect(group).toMatchObject({
      type: type.toLowerCase(),
      value,
      matchedRows: 1,
    });
    if (!group) throw Error("上限に近い値がありません");
    expect(
      await send({
        kind: "rows",
        column: 1,
        index: group.index,
        offset: 0,
      }),
    ).toMatchObject({ kind: "rows", table: { rows: [[value, "4"]] } });
    const offset = Math.floor(byteLength / 256) * 256;
    expect(
      await send({
        kind: "valueBytes",
        column: 1,
        index: group.index,
        offset,
      }),
    ).toEqual({
      kind: "valueBytes",
      index: group.index,
      offset,
      hex: hexByte.repeat(byteLength - offset),
    });
  },
);

it("UTF-16 の埋め込み NUL と空のバイト列を型を保って照合する", async () => {
  const bytes = databaseBytes(`
    PRAGMA encoding = 'UTF-16be';
    CREATE TABLE samples(id INTEGER PRIMARY KEY, value);
    INSERT INTO samples VALUES
      (1, x''), (2, ''), (3, CAST(x'006100000062' AS TEXT)),
      (4, x'006100000062'), (5, NULL);
  `);
  const send = await launchGroupsWorker();
  expect(
    await send({
      kind: "openGroups",
      bytes,
      tableIndex: 0,
      tableId: await snapshotTableId("samples"),
    }),
  ).toMatchObject({ kind: "columns" });
  const list = await send({ kind: "group", column: 1, offset: 0 });
  if (list.kind !== "groups") throw Error("値ごとの件数がありません");
  expect(list.groups).toHaveLength(5);
  const rowIds: Record<string, string> = {
    'blob:{"bytes":0}': "1",
    'text:""': "2",
    'text:"a\\u0000b"': "3",
    'blob:{"bytes":6}': "4",
    "null:null": "5",
  };
  for (const group of list.groups) {
    const rowId = rowIds[`${group.type}:${JSON.stringify(group.value)}`];
    expect(rowId).toBeDefined();
    expect(
      await send({
        kind: "rows",
        column: 1,
        index: group.index,
        offset: 0,
      }),
    ).toMatchObject({ kind: "rows", table: { rows: [[group.value, rowId]] } });
  }
  const utf16 = list.groups.find(
    (group) => group.type === "text" && group.byteLength === 6,
  );
  if (!utf16) throw Error("UTF-16 の値がありません");
  expect(
    await send({
      kind: "valueBytes",
      column: 1,
      index: utf16.index,
      offset: 0,
    }),
  ).toEqual({
    kind: "valueBytes",
    index: utf16.index,
    offset: 0,
    hex: "006100000062",
  });
});
