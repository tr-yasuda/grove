import init from "sql.js";
import { expect, it, vi } from "vitest";
import type {
  SnapshotRecordRequest,
  SnapshotRecordResult,
} from "./snapshotRecord.ts";

async function readRecord(
  sql: string,
  request: Omit<SnapshotRecordRequest, "bytes">,
) {
  const sqlite = await init();
  const database = new sqlite.Database();
  let bytes: ArrayBuffer;
  try {
    database.exec(sql);
    bytes = new Uint8Array(database.export()).buffer;
  } finally {
    database.close();
  }
  const worker = {
    onmessage: undefined as
      | ((event: { data: SnapshotRecordRequest }) => Promise<void>)
      | undefined,
    postMessage: vi.fn<(result: SnapshotRecordResult) => void>(),
  };
  vi.stubGlobal("self", worker);
  try {
    vi.resetModules();
    await import("./record.worker.ts");
    await worker.onmessage?.({ data: { ...request, bytes } });
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    return worker.postMessage.mock.calls[0]?.[0];
  } finally {
    vi.unstubAllGlobals();
  }
}

it("絞り込み後の表示2行目から64ビット整数と一覧で省略された本文を読み取る", async () => {
  const result = await readRecord(
    `CREATE TABLE "order detail" (id, status, "long""note");
     INSERT INTO "order detail" VALUES
       (0, 'skip', '別の状態'),
       (1, 'ready', '別の本文'),
       (9223372036854775807, 'ready', printf('%0512d', 0) || '本文の末尾');`,
    {
      tableIndex: 0,
      filter: { column: 1, type: "text", value: "ready" },
      rowIndex: 1,
      offset: 0,
    },
  );
  expect(result).toMatchObject({
    kind: "found",
    offset: 0,
    total: 3,
    fields: [
      { label: "id", type: "integer", value: "9223372036854775807" },
      { label: "status", type: "text", value: "ready" },
      {
        label: 'long"note',
        type: "text",
        value: "0".repeat(512) + "本文の末尾",
        byteLength: 527,
        truncated: false,
        encoding: "text",
      },
    ],
  });
});

it("一覧から省略された列も、仮想生成列を除き16列ずつ読む", async () => {
  const columns = Array.from(
    { length: 25 },
    (_, index) => `value_${index + 1}`,
  );
  const result = await readRecord(
    `CREATE TABLE wide (${columns.join(", ")},
       skipped AS (value_1 || '-virtual') VIRTUAL,
       stored AS (value_25 || '-stored') STORED);
     INSERT INTO wide (${columns.join(", ")}) VALUES
       (${columns.map((_, index) => index + 1).join(", ")});`,
    { tableIndex: 0, rowIndex: 0, offset: 16 },
  );
  expect(result).toMatchObject({
    kind: "found",
    offset: 16,
    total: 26,
    fields: [
      ...Array.from({ length: 9 }, (_, index) => ({
        label: `value_${index + 17}`,
        value: String(index + 17),
      })),
      { label: "stored", type: "text", value: "25-stored" },
    ],
  });
});

it("文字の途中で切れたUTF-16と大きいBLOBの省略を明示し、次の列は独立して表示する", async () => {
  const result = await readRecord(
    `PRAGMA encoding = 'UTF-16le';
     CREATE TABLE notes (body, next, attachment, empty_blob, empty_text, marker, number);
     INSERT INTO notes VALUES (printf('%02047d', 0) || '🧪',
       '次', zeroblob(4097), x'', '', NULL, 1.0);`,
    { tableIndex: 0, rowIndex: 0, offset: 0 },
  );
  expect(result).toMatchObject({
    kind: "found",
    fields: [
      {
        type: "text",
        value: "0".repeat(2047),
        byteLength: 4098,
        truncated: true,
        encoding: "text",
      },
      { type: "text", value: "次", byteLength: 2, encoding: "text" },
      {
        type: "blob",
        value: "00".repeat(4096),
        byteLength: 4097,
        truncated: true,
        encoding: "hex",
      },
      {
        type: "blob",
        value: "",
        byteLength: 0,
        truncated: false,
        encoding: "hex",
      },
      {
        type: "text",
        value: "",
        byteLength: 0,
        truncated: false,
        encoding: "text",
      },
      { type: "null", value: null, byteLength: null, encoding: null },
      { type: "real", value: "1", byteLength: null, encoding: null },
    ],
  });
});

it("不正なUTF-8を保持するTEXTは格納型を維持して16進数で読む", async () => {
  const result = await readRecord(
    `CREATE TABLE samples (value);
     INSERT INTO samples VALUES (CAST(x'6100ff' AS TEXT));`,
    { tableIndex: 0, rowIndex: 0, offset: 0 },
  );
  expect(result).toMatchObject({
    kind: "found",
    fields: [
      {
        type: "text",
        value: "6100ff",
        byteLength: 3,
        truncated: false,
        encoding: "hex",
      },
    ],
  });
});

it("列の宣言と主キー索引で照合順序が異なる場合は主キー索引で表示順を揃える", async () => {
  const result = await readRecord(
    `CREATE TABLE scans (tag TEXT COLLATE NOCASE, payload,
       PRIMARY KEY (tag COLLATE BINARY DESC)) WITHOUT ROWID;
     INSERT INTO scans VALUES ('A', '大文字'), ('a', '小文字');`,
    { tableIndex: 0, rowIndex: 0, offset: 0 },
  );
  expect(result).toMatchObject({
    kind: "found",
    fields: [
      { label: "tag", value: "a" },
      { label: "payload", value: "小文字" },
    ],
  });
});

it("全rowid別名が実在の列で隠れている場合は表示番号から行を推測しない", async () => {
  const result = await readRecord(
    `CREATE TABLE scans (ROWID, _rowid_, oid, payload);
     CREATE INDEX searches ON scans (payload);
     INSERT INTO scans VALUES ('x', 'y', 'z', '後'), ('x', 'y', 'z', '先');`,
    { tableIndex: 0, rowIndex: 1, offset: 0 },
  );
  expect(result).toEqual({ kind: "unsupported" });
});

it.each([
  { rowIndex: 1, offset: 0 },
  { rowIndex: 0, offset: 1 },
  { rowIndex: 0, offset: 16 },
])(
  "存在しない行や列ページを拒否する ($rowIndex, $offset)",
  async (position) => {
    const result = await readRecord(
      "CREATE TABLE samples (value); INSERT INTO samples VALUES ('visible');",
      { tableIndex: 0, ...position },
    );
    expect(result).toEqual({ kind: "failed" });
  },
);

it("NUL と文字列のバックスラッシュゼロが異なる位置にあれば同じ長さでも区別する", async () => {
  const result = await readRecord(
    `CREATE TABLE items (a,b,c);
 INSERT INTO items VALUES (CAST(x'6100625c30' AS TEXT), CAST(x'615c306200' AS TEXT), CAST(x'615c30' AS TEXT));`,
    { tableIndex: 0, rowIndex: 0, offset: 0 },
  );
  expect(result).toMatchObject({
    kind: "found",
    fields: [
      { type: "text", byteLength: 5, encoding: "hex", value: "6100625c30" },
      { type: "text", byteLength: 5, encoding: "hex", value: "615c306200" },
      { type: "text", byteLength: 3, encoding: "text", value: "a\\0" },
    ],
  });
});
