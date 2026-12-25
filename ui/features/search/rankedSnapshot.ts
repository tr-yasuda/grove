import { rankGroups, type Result } from "./search.ts";

// 同一スナップショットだけで上位件数をキャッシュする。集合内の上位から
// 外れた候補には、全体の順位でも必ず同数以上の先行候補がある。
const RECENT_QUERIES = 16;
const MAX_CACHED_QUERY_LENGTH = 256;
export function rankSnapshot(listing: { rows: Result[]; keys: string[] }) {
  const recent = new Map<string, Result[]>();
  return function matchSnapshot(query: string) {
    const cached = recent.get(query);
    if (cached) return cached;
    const matches = rankGroups([listing], query);
    if (query.length <= MAX_CACHED_QUERY_LENGTH) {
      recent.set(query, matches);
      if (recent.size > RECENT_QUERIES) {
        const oldest = recent.keys().next();
        if (!oldest.done) recent.delete(oldest.value);
      }
    }
    return matches;
  };
}
