import init from "sql.js/dist/sql-wasm-inline.js";
import { afterEach, expect, test, vi } from "vitest";
import type { MigrationReply, MigrationRequest } from "./snapshotMigration.ts";

vi.mock("sql.js/dist/sql-wasm-inline.js", async (load) => ({
  default: vi.fn(
    (await load<typeof import("sql.js/dist/sql-wasm-inline.js")>()).default,
  ),
}));

const sqlite = await init({ useOldExtensionFunctions: false });

async function receiveMigrationRequests() {
  const workerScope = {
    onmessage: undefined as
      | ((event: MessageEvent<MigrationRequest>) => Promise<void>)
      | undefined,
    postMessage: vi.fn<(reply: MigrationReply) => void>(),
  };
  vi.stubGlobal("self", workerScope);
  vi.resetModules();
  await import("./migration.worker.ts");
  const receive = workerScope.onmessage;
  if (!receive) throw Error("移行 Worker の受信口がありません。");
  return {
    async send(request: MigrationRequest) {
      workerScope.postMessage.mockClear();
      await receive(new MessageEvent("message", { data: request }));
      expect(workerScope.postMessage).toHaveBeenCalledOnce();
      return workerScope.postMessage.mock.calls[0][0];
    },
  };
}

function originalDatabase() {
  const db = new sqlite.Database();
  try {
    db.run(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY); INSERT INTO orders VALUES (1);",
    );
    return Uint8Array.from(db.export()).buffer;
  } finally {
    db.close();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("受信した SQL を受信したコピーに適用し、続く試行には移行後のスキーマを持ち越さない", async () => {
  const worker = await receiveMigrationRequests();
  const bytes = originalDatabase();
  expect(
    await worker.send({
      source: "ALTER TABLE orders ADD COLUMN total INTEGER;",
      bytes,
    }),
  ).toEqual({
    kind: "compared",
    foreignKeysBefore: { kind: "counted", count: 0 },
    foreignKeysAfter: { kind: "counted", count: 0 },
    changes: [
      {
        name: "orders",
        type: "table",
        kind: "changed",
        before: "CREATE TABLE orders (id INTEGER PRIMARY KEY)",
        after: "CREATE TABLE orders (id INTEGER PRIMARY KEY, total INTEGER)",
      },
    ],
  });
  expect(
    await worker.send({ source: "SELECT total FROM orders;", bytes }),
  ).toEqual({
    kind: "statementFailed",
    statement: 1,
    message: "no such column: total",
    foreignKeysBefore: { kind: "counted", count: 0 },
  });
  expect(
    await worker.send({ source: "SELECT id FROM orders;", bytes }),
  ).toEqual({
    kind: "compared",
    foreignKeysBefore: { kind: "counted", count: 0 },
    foreignKeysAfter: { kind: "counted", count: 0 },
    changes: [],
  });
});

test("SQLite の初期化失敗を応答し、次の試行は実行できる", async () => {
  const worker = await receiveMigrationRequests();
  const bytes = originalDatabase();
  vi.mocked(init).mockRejectedValueOnce(Error("SQLite を初期化できません"));
  expect(
    await worker.send({ source: "SELECT id FROM orders;", bytes }),
  ).toEqual({
    kind: "failed",
  });
  expect(
    await worker.send({ source: "SELECT id FROM orders;", bytes }),
  ).toMatchObject({
    kind: "compared",
    changes: [],
  });
});
