import init from "sql.js/dist/sql-wasm-inline.js";

// Limit both structured-clone payload and the number of DOM cells a query can create.
const MAX_RESULT_CELLS = 5_000;
const MAX_RESULT_CHARS = 500_000;
const MAX_ROWS_PER_TABLE = 200;
const MAX_CELL_CHARS = 2_048;
const MAX_TABLES = 10;

self.onmessage = async ({ data: { source, english } }) => {
  try {
    const sql = await init(),
      db = new sql.Database();
    try {
      const tables = [];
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
        return value;
      }
      for (const statement of db.iterateStatements(source)) {
        const columns = statement.getColumnNames().map(countCell);
        const rows: string[][] = [];
        while (statement.step()) {
          if (rows.length >= MAX_ROWS_PER_TABLE)
            throw Error(
              english
                ? `Use LIMIT to return at most ${MAX_ROWS_PER_TABLE} rows.`
                : `結果は${MAX_ROWS_PER_TABLE}行までです。LIMIT を指定してください。`,
            );
          rows.push(
            statement
              .get()
              .map((value) =>
                value === null
                  ? "NULL"
                  : value instanceof Uint8Array
                    ? "[BLOB]"
                    : String(value).slice(0, MAX_CELL_CHARS),
              )
              .map(countCell),
          );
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
