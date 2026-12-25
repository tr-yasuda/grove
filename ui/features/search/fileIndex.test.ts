import { it, expect } from "vitest";
import { createFileIndex } from "./fileIndex.ts";
import { rank, rankGroups } from "./search.ts";

it("matches an exhaustive stable ranking across edits, ties, changing sessions and history", () => {
	const paths = Array.from(
		{ length: 1500 },
		(_, index) => `src/日本語/${index}/handler.ts`,
	);
	const files = paths.map((label) => ({ type: "File", label }));
	const matchFiles = createFileIndex(paths);
	const queries = [
		"",
		"  ",
		"日本",
		"ts",
		"H Ts",
		"han",
		"handler.ts",
		"h",
		"nonexistent",
		...Array.from({ length: 30 }, (_, index) => String(index)),
		"h",
		"日本",
	];
	for (const [turn, query] of queries.entries()) {
		const sessions = [{ type: "Session", label: paths[turn] }];
		const history = [{ type: "History", label: "handler.ts", seq: turn }];
		expect(
			rankGroups(
				[{ rows: sessions }, { rows: matchFiles(query) }, { rows: history }],
				query,
			),
		).toEqual(rank([...sessions, ...files, ...history], query));
	}
});
it("isolates cached paths across updates", () => {
	const before = createFileIndex(["before.ts"]);
	const after = createFileIndex(["after.ts"]);
	expect(before("ts")).toBe(before("ts"));
	expect(after("ts")).toEqual([{ type: "File", label: "after.ts" }]);
});

it("the indexed suffix check preserves skips, repeated letters, Unicode and case changes", () => {
	const paths = [
		"aa",
		"a-a",
		"a.aaa",
		"src/a b.ts",
		"ab",
		"a名bb",
		"a😀b",
		"README.md",
	];
	const match = createFileIndex(paths);
	const rows = paths.map((label) => ({ type: "File", label }));
	for (const query of [
		"aaa",
		"a aa",
		"a名b",
		"a😀",
		"😀b",
		"a.t",
		"a.b",
		"RdM",
		"abc",
		"aab",
		"A BB",
	]) {
		expect(match(query)).toEqual(rank(rows, query));
	}
});

it("doesn't combine surrogate halves from unrelated symbols to match another emoji", () => {
	const matchFiles = createFileIndex(["😁🌀.ts", "🜀.ts"]);
	expect(matchFiles("🜀")).toEqual([{ type: "File", label: "🜀.ts" }]);
});
