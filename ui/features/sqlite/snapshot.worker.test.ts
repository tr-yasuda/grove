import init from "sql.js/dist/sql-wasm-inline.js";
import { afterEach, expect, it, vi } from "vitest";
import type {
  SnapshotRequest,
  SnapshotWorkerReply,
} from "./snapshot.worker.ts";
import type { ParentRowRequest } from "./snapshotParentRow.ts";
import type { SchemaRequest } from "./snapshotSchema.ts";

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

async function launchSnapshotWorker() {
  const scope = {
    onmessage: undefined as
      | ((
          event: MessageEvent<
            SnapshotRequest | SchemaRequest | ParentRowRequest
          >,
        ) => Promise<void>)
      | undefined,
    postMessage: vi.fn<(reply: SnapshotWorkerReply) => void>(),
  };
  vi.stubGlobal("self", scope);
  vi.resetModules();
  await import("./snapshot.worker.ts");

  return async (
    request: SnapshotRequest | SchemaRequest | ParentRowRequest,
  ) => {
    await scope.onmessage?.(new MessageEvent("message", { data: request }));
    expect(scope.postMessage).toHaveBeenCalledOnce();
    const [reply] = scope.postMessage.mock.calls[0];
    scope.postMessage.mockClear();
    return reply;
  };
}

afterEach(() => vi.unstubAllGlobals());

it("静止コピーの再読み込みでテーブルが増えても、同じ名前のテーブルを新しい版から読み取る", async () => {
  const send = await launchSnapshotWorker();
  const original = await send({
    kind: "open",
    bytes: databaseBytes(
      "CREATE TABLE orders (id INTEGER); INSERT INTO orders VALUES (3)",
    ),
  });
  expect(original).toMatchObject({
    kind: "opened",
    catalog: { names: [{ label: "orders" }] },
    selected: 0,
    table: { rows: [["3"]] },
  });
  if (original.kind !== "opened") throw Error("Expected the copy to open");

  const reload = await launchSnapshotWorker();
  const replacement = await reload({
    kind: "open",
    bytes: databaseBytes(
      "CREATE TABLE adjustments (id INTEGER); CREATE TABLE orders (id INTEGER); INSERT INTO orders VALUES (8)",
    ),
    preferredTable: original.catalog.names[0].id,
  });
  expect(replacement).toMatchObject({
    kind: "opened",
    catalog: { names: [{ label: "adjustments" }, { label: "orders" }] },
    selected: 1,
    table: { rows: [["8"]] },
  });
  expect(await reload({ kind: "table", index: 0 })).toMatchObject({
    kind: "table",
    table: { columns: ["id"], rows: [] },
  });
});

it("同じバイト列と絞り込み条件で、選択行の参照先を特定する", async () => {
  const bytes = databaseBytes(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE orders (buyer INTEGER REFERENCES customers(id), label TEXT);
    INSERT INTO customers VALUES (1, '最初の顧客'), (2, '対象の顧客');
    INSERT INTO orders VALUES (1, '保留'), (2, '完了');
  `);
  const send = await launchSnapshotWorker();
  const opened = await send({ kind: "open", bytes });
  expect(opened).toMatchObject({
    kind: "opened",
    catalog: { names: [{ label: "customers" }, { label: "orders" }] },
  });
  const filter = { column: 1, type: "text", value: "完了" } as const;
  expect(await send({ kind: "filter", index: 1, filter })).toMatchObject({
    kind: "table",
    table: { rows: [["2", "完了"]] },
  });
  expect(
    await send({
      kind: "findParentRow",
      bytes,
      tableIndex: 1,
      rowIndex: 0,
      filter,
      keyIndex: 0,
    }),
  ).toMatchObject({
    kind: "parentRow",
    result: {
      kind: "found",
      table: { columns: ["id", "name"], rows: [["2", "対象の顧客"]] },
    },
  });
});

it("比較では閲覧中のコピーと独立して受け取った2つの定義を比較し、壊れた側を伝える", async () => {
  const send = await launchSnapshotWorker();
  const before = databaseBytes("CREATE TABLE orders (id INTEGER)");
  const after = databaseBytes("CREATE TABLE orders (id INTEGER, amount REAL)");
  const wrong = new Uint8Array(4096).fill(255).buffer;
  const opened = await send({
    kind: "open",
    bytes: databaseBytes(
      "CREATE TABLE products (name TEXT); INSERT INTO products VALUES ('確認中の商品')",
    ),
  });
  expect(opened).toMatchObject({
    kind: "opened",
    table: { rows: [["確認中の商品"]] },
  });
  expect(await send({ kind: "compareSchema", before, after })).toMatchObject({
    kind: "schemaCompared",
    comparison: {
      kind: "compared",
      changes: [
        {
          name: "orders",
          kind: "changed",
          before: "CREATE TABLE orders (id INTEGER)",
          after: "CREATE TABLE orders (id INTEGER, amount REAL)",
        },
      ],
    },
  });
  expect(await send({ kind: "compareSchema", before, after: wrong })).toEqual({
    kind: "schemaCompared",
    comparison: { kind: "invalid", side: "after" },
  });
  expect(await send({ kind: "table", index: 0 })).toMatchObject({
    kind: "table",
    table: { rows: [["確認中の商品"]] },
  });
});

it("破損したコピーを開けない場合は、前のコピーを読み出せない", async () => {
  const send = await launchSnapshotWorker();
  const bytes = databaseBytes(
    "CREATE TABLE orders (id); INSERT INTO orders VALUES (1)",
  );
  expect(await send({ kind: "open", bytes })).toMatchObject({ kind: "opened" });
  expect(
    await send({ kind: "open", bytes: new Uint8Array(4096).fill(255).buffer }),
  ).toEqual({ kind: "failed" });
  expect(await send({ kind: "table", index: 0 })).toEqual({
    kind: "table",
    table: null,
  });
});
