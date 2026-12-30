// Bound both sorted insertion work and the number of rows crossing the worker boundary.
export const RESULT_LIMIT = 60;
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
  // A fuzzy match must also contain the last two characters at or after their
  // query offsets. Skip scoring common prefixes of unrelated paths.
  const lastOffset = query.length - 1;
  const lastCharacter = query[lastOffset];
  const penultimate = query[lastOffset - 1];
  // Match whole code points so two different emoji cannot supply half a
  // match each. indexOf and the suffix prefilter still use UTF-16 offsets.
  const symbols = Array.from(query);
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
      if (
        keys &&
        lastOffset > 1 &&
        (candidate.indexOf(lastCharacter, lastOffset) < 0 ||
          candidate.indexOf(penultimate, lastOffset - 1) < 0)
      )
        continue;
      let cursor = 0,
        score = 0;
      for (let queryIndex = 0; queryIndex < symbols.length; queryIndex++) {
        const symbol = symbols[queryIndex];
        const matchOffset = candidate.indexOf(symbol, cursor);
        if (matchOffset < 0) {
          cursor = -1;
          break;
        }
        score +=
          (matchOffset === cursor ? CONTIGUOUS_BONUS : 0) +
          (!matchOffset || "/ ._-".includes(candidate[matchOffset - 1])
            ? WORD_START_BONUS
            : 0) -
          Math.min(MAX_GAP_PENALTY, matchOffset - cursor);
        cursor = matchOffset + symbol.length;
      }
      score -= candidate.length / CHARS_PER_PENALTY_POINT;
      if (
        cursor < 0 ||
        (hits.length === RESULT_LIMIT && hits[RESULT_LIMIT - 1].score >= score)
      )
        continue;
      // Stable insertion into the bounded top results only.
      let insertionIndex = hits.length;
      while (insertionIndex && hits[insertionIndex - 1].score < score)
        insertionIndex--;
      hits.splice(insertionIndex, 0, { result, score });
      if (hits.length > RESULT_LIMIT) hits.pop();
    }
  }
  return hits.map((hit) => hit.result);
}
