import type { Session } from "../../../src/store.ts";

export const filters = [
  "@inbox",
  "@waiting",
  "@failed",
  "@review",
  "@running",
  "@interrupted",
] as const;
export type Filter = (typeof filters)[number];

export function matches(
  session: Pick<Session, "state" | "archived">,
  filter: Filter,
) {
  if (session.archived) return false;
  const state = session.state;
  if (filter === "@inbox")
    return state === "waiting" || state === "failed" || state === "interrupted";
  return filter === "@review" ? state === "completed" : filter === "@" + state;
}

export function sessionQuery(query: string) {
  const [token, ...words] = query.trim().split(/\s+/);
  const filter = filters.find((value) => value === token?.toLowerCase());
  return filter && { filter, text: words.join(" ") };
}
