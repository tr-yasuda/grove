import * as fc from "fast-check";
import { it, expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { FileSlots } from "./fileSlots.ts";
import { rank, type Result } from "./search.ts";
import { createSearchIndex } from "./searchIndex.ts";

const phrase = fc
	.array(fc.constantFrom(...Array.from("AaB_/. 　名💡😁🌀🜀İ")), {
		maxLength: 10,
	})
	.map((symbols) => symbols.join(""));

// Independent membership oracle: walk Unicode code points once, without an
// index, score, or substring search. Stay below the top-60 cutoff here.
function containsSubsequence(label: string, query: string) {
	const wanted = Array.from(query.toLowerCase().replace(/\s/g, ""));
	let next = 0;
	for (const symbol of label.toLowerCase()) if (symbol === wanted[next]) next++;
	return next === wanted.length;
}

it("文字の間隔や繰り返しにかかわらずUnicodeの部分列に一致する候補だけを返す", () => {
	return fc.assert(
		fc.property(
			fc.array(phrase, { maxLength: 24 }),
			fc.oneof(phrase, fc.constantFrom("💡", "😁", "🌀", "🜀")),
			(paths, query) => {
				const response = createSearchIndex()({
					id: 1,
					slot: 0,
					files: paths,
					query,
				});
				expect(response.results.map((result) => result.label).sort()).toEqual(
					paths.filter((path) => containsSubsequence(path, query)).sort(),
				);
			},
		),
		propertySettings(300),
	);
});

const snapshotId = fc.integer({ min: 0, max: 2 });
const searchStep = fc.record({
	snapshot: snapshotId,
	replace: fc.boolean(),
	history: fc.option(phrase),
	query: fc.oneof(phrase, fc.constantFrom("", "ts", "名", "a", "SRC", "🌀")),
});
it("キャッシュの削除・置換や履歴の差分更新後もキャッシュを使わない場合と同じ上位候補を返す", () => {
	return fc.assert(
		fc.property(
			fc.array(searchStep, { minLength: 2, maxLength: 20 }),
			(steps) => {
				const search = createSearchIndex();
				const slots = new FileSlots();
				// More files than visible results, including ties across the cutoff.
				const listing = (generation: number) =>
					Array.from(
						{ length: 70 },
						(_, index) => `src/名${generation}/a${index}.ts`,
					);
				const snapshots = [listing(0), listing(1), listing(2)];
				const history: Result[] = [];
				for (const [id, step] of steps.entries()) {
					if (step.replace)
						snapshots[step.snapshot] = listing(snapshots.length + id);
					const files = snapshots[step.snapshot];
					const workspaceEntries = [
						{ type: "Session", id: String(step.snapshot), label: files[0] },
						{ type: "Command", label: "Search", alias: "名前" },
					];
					const historyEntries =
						step.history === null
							? undefined
							: [{ type: "History", label: step.history, seq: id }];
					if (historyEntries) history.unshift(...historyEntries);
					const response = search({
						id,
						query: step.query,
						...slots.select(files),
						workspaceEntries,
						historyEntries,
					});
					const allCandidates = [
						...workspaceEntries,
						...files.map((label) => ({ type: "File", label })),
						...history,
					];
					expect(response).toEqual({
						id,
						query: step.query,
						results: rank(allCandidates, step.query),
					});
				}
			},
		),
		propertySettings(60),
	);
});

it("履歴の上位が同点でも追加直後に古い検索キャッシュを捨て、1万件を超えた発言を返さない", () => {
	const search = createSearchIndex();
	const entry = (seq: number) => ({
		type: "History",
		seq,
		label: seq === 1 ? "期限の境界" : "修正依頼",
	});
	const historyEntries = Array.from({ length: 10000 }, (_, index) =>
		entry(10000 - index),
	);
	const searchHistory = (id: number, query: string) =>
		search({ id, query, slot: 0 }).results;
	search({ id: 1, slot: 0, query: "", files: [], historyEntries });
	expect(searchHistory(2, "境界")).toEqual([entry(1)]);
	expect(searchHistory(3, "修正")).toEqual(rank(historyEntries, "修正"));
	const latest = entry(10001);
	const refreshed = search({
		id: 4,
		slot: 0,
		query: "修正",
		historyEntries: [latest],
	});
	expect(refreshed.results).toEqual(
		rank([latest, ...historyEntries.slice(0, -1)], "修正"),
	);
	expect(searchHistory(5, "境界")).toEqual([]);
});
