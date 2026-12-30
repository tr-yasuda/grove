import { RESULT_LIMIT, searchText } from "./search.ts";
import { rankSnapshot } from "./rankedSnapshot.ts";

export function createFileIndex(paths: string[]) {
  const rows = paths.map((label) => ({ type: "File", label }));
  const keys = rows.map(searchText);
  const rank = rankSnapshot({ rows, keys });
  return (query: string, filesOnly = false) => {
    const matches = rank(query);
    if (!filesOnly || !query) return matches;

    // A directory with the requested name can fill every fuzzy result slot.
    const input = query.toLowerCase();
    const suffix = "/" + input;
    const exactPath = [];
    const exactName = [];
    for (const [index, key] of keys.entries()) {
      if (key === input) {
        if (rows[index].label === query) exactPath.unshift(rows[index]);
        else if (exactPath.length < RESULT_LIMIT) exactPath.push(rows[index]);
      } else if (exactName.length < RESULT_LIMIT && key.endsWith(suffix)) {
        exactName.push(rows[index]);
      }
    }
    if (!exactPath.length && !exactName.length) return matches;
    return [...new Set([...exactPath, ...exactName, ...matches])].slice(
      0,
      RESULT_LIMIT,
    );
  };
}
