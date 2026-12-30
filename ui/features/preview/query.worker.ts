import init from "sql.js/dist/sql-wasm-inline.js";
import {
  queryCellText,
  type QueryCell,
  type QueryTable,
} from "./queryResult.ts";

// Limit both structured-clone payload and the number of DOM cells a query can create.
const MAX_RESULT_CELLS = 5_000;
const MAX_RESULT_CHARS = 500_000;
const MAX_ROWS_PER_TABLE = 200;
const MAX_CELL_CHARS = 2_048;
const MAX_TABLES = 10;

function resultCell(value: unknown): QueryCell {
  if (typeof value === "string") {
    if (value.length <= MAX_CELL_CHARS) return value;
    const lastCodePoint = value.codePointAt(MAX_CELL_CHARS - 1) ?? 0;
    const end = lastCodePoint > 0xffff ? MAX_CELL_CHARS - 1 : MAX_CELL_CHARS;
    return { kind: "truncated", text: value.slice(0, end) };
  }
  if (value instanceof Uint8Array) return { kind: "blob" };
  if (value === null || typeof value === "number" || typeof value === "bigint")
    return value;
  throw Error("Unexpected SQLite result value.");
}

self.onmessage = async ({ data: { source, english } }) => {
  try {
    const sql = await init(),
      db = new sql.Database();
    try {
      const tables: QueryTable[] = [];
      let resultCells = 0,
        resultChars = 0;
      function countCell(value: string) {
        resultChars += value.length;
        if (++resultCells > MAX_RESULT_CELLS || resultChars > MAX_RESULT_CHARS)
          throw Error(
            english
              ? "Result too large. Reduce the number of columns or use LIMIT."
              : "結果が大きすぎます。列を減らすか LIMIT を指定してください。",
          );
      }
      for (const statement of db.iterateStatements(source)) {
        const columns = statement.getColumnNames();
        for (const column of columns) countCell(column);
        const rows: QueryCell[][] = [];
        while (statement.step()) {
          if (rows.length >= MAX_ROWS_PER_TABLE)
            throw Error(
              english
                ? `Use LIMIT to return at most ${MAX_ROWS_PER_TABLE} rows.`
                : `結果は${MAX_ROWS_PER_TABLE}行までです。LIMIT を指定してください。`,
            );
          // sql.js supports get(null, { useBigInt: true }), but @types/sql.js
          // still declares only the bind argument and omits bigint results.
          const values: unknown = Reflect.apply(statement.get, statement, [
            null,
            { useBigInt: true },
          ]);
          if (!Array.isArray(values) || values.length !== columns.length)
            throw Error("Unexpected SQLite result row.");
          const row = values.map(resultCell);
          for (const cell of row) countCell(queryCellText(cell));
          rows.push(row);
        }
        if (columns.length) tables.push({ columns, rows });
        if (tables.length > MAX_TABLES)
          throw Error(
            english
              ? `Return at most ${MAX_TABLES} tables.`
              : `結果は${MAX_TABLES}テーブルまでです。`,
          );
      }
      self.postMessage({ tables });
    } finally {
      db.close();
    }
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
