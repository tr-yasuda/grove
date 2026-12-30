import { RESULT_LIMIT, searchText, type Result } from "./search.ts";
import { rankSnapshot } from "./rankedSnapshot.ts";

export function createFileIndex(paths: string[]) {
  const rows = paths.map((label) => ({ type: "File", label }));
  const keys = rows.map(searchText);
  const rank = rankSnapshot({ rows, keys });
  // 同名のディレクトリだけであいまい検索の上位が埋まる場合も、全パスから完全一致を探す。
  function* preferredFiles(query: string) {
    const input = query.toLowerCase();
    const suffix = "/" + input;
    const exact = rows.find((row) => row.label === query);
    if (exact) yield exact;
    for (const [index, key] of keys.entries()) {
      if (key === input) yield rows[index];
    }
    for (const [index, key] of keys.entries()) {
      if (key.endsWith(suffix)) yield rows[index];
    }
    yield* rank(query);
  }

  return (query: string, filesOnly = false) => {
    if (!filesOnly || !query) return rank(query);
    const matches = new Set<Result>();
    for (const file of preferredFiles(query)) {
      matches.add(file);
      if (matches.size === RESULT_LIMIT) break;
    }
    return [...matches];
  };
}
