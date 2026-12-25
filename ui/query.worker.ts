import init from "sql.js/dist/sql-asm.js";
self.onmessage = async ({ data: source }) => {
	try {
		const sql = await init(),
			db = new sql.Database();
		try {
			const tables = [];
			let cells = 0,
				chars = 0;
			function cap(value: string) {
				chars += value.length;
				if (++cells > 5000 || chars > 500000)
					throw Error(
						"Result too large. Reduce the number of columns or use LIMIT.",
					);
				return value;
			}
			for (const statement of db.iterateStatements(source)) {
				const columns = statement.getColumnNames().map(cap);
				const rows: string[][] = [];
				while (statement.step()) {
					if (rows.length >= 200)
						throw Error("結果は200行までです。LIMIT を指定してください。");
					rows.push(
						statement
							.get()
							.map((v) =>
								v === null
									? "NULL"
									: v instanceof Uint8Array
										? "[BLOB]"
										: String(v).slice(0, 2048),
							)
							.map(cap),
					);
				}
				if (columns.length) tables.push({ columns, rows });
				if (tables.length > 10) throw Error("結果は10テーブルまでです。");
			}
			self.postMessage({ tables });
		} finally {
			db.close();
		}
	} catch (e) {
		self.postMessage({ error: String(e) });
	}
};
