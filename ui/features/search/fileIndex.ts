import { searchText } from "./search.ts";
import { rankSnapshot } from "./rankedSnapshot.ts";
export function createFileIndex(paths: string[]) {
  const rows = paths.map((label) => ({ type: "File", label }));
  return rankSnapshot({ rows, keys: rows.map(searchText) });
}
