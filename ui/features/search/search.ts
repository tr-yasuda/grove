// Bound both sorted insertion work and the number of rows crossing the worker boundary.
const RESULT_LIMIT = 60;
// Prefer adjacent letters and word starts. Longer paths lose only a fraction of a point.
const CONTIGUOUS_BONUS = 8;
const WORD_START_BONUS = 6;
const MAX_GAP_PENALTY = 12;
const CHARS_PER_PENALTY_POINT = 500;
export type Result = {
	type: string;
	label: string;
	alias?: string;
	id?: string;
	seq?: number;
};
export function searchText(result: Result) {
	return (
		result.alias && result.alias !== result.label
			? `${result.alias} ${result.label}`
			: result.label
	).toLowerCase();
}
type Group = { rows: Result[]; keys?: string[] };
export function rank(rows: Result[], input: string) {
	return rankGroups([{ rows }], input);
}
export function rankGroups(groups: Group[], input: string) {
	const query = input.toLowerCase().replace(/\s/g, "");
	const hits: { result: Result; score: number }[] = [];
	for (const { rows, keys } of groups) {
		for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
			const result = rows[rowIndex];
			if (!query) {
				hits.push({ result, score: 0 });
				if (hits.length === RESULT_LIMIT) return hits.map((hit) => hit.result);
				continue;
			}
			const candidate = keys?.[rowIndex] ?? searchText(result);
			if (query.length > candidate.length) continue;
			let cursor = 0,
				score = 0;
			for (let queryIndex = 0; queryIndex < query.length; queryIndex++) {
				const i = candidate.indexOf(query[queryIndex], cursor);
				if (i < 0) {
					cursor = -1;
					break;
				}
				score +=
					(i === cursor ? CONTIGUOUS_BONUS : 0) +
					(!i || "/ ._-".includes(candidate[i - 1]) ? WORD_START_BONUS : 0) -
					Math.min(MAX_GAP_PENALTY, i - cursor);
				cursor = i + 1;
			}
			score -= candidate.length / CHARS_PER_PENALTY_POINT;
			if (
				cursor < 0 ||
				(hits.length === RESULT_LIMIT && hits[RESULT_LIMIT - 1].score >= score)
			)
				continue;
			// Stable insertion into the bounded top results only.
			let i = hits.length;
			while (i && hits[i - 1].score < score) i--;
			hits.splice(i, 0, { result, score });
			if (hits.length > RESULT_LIMIT) hits.pop();
		}
	}
	return hits.map((hit) => hit.result);
}
