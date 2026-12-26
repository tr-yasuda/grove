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

// Keep keyboard navigation in exactly the same order as the sidebar.
export function sessionRows<T extends Session>(
  sessions: T[],
  archive: boolean,
  inbox: boolean,
) {
  const attention = sessions.filter((session) => matches(session, "@inbox"));
  const visibleSessions =
    !archive && inbox
      ? attention
      : sessions.filter((session) => !!session.archived === archive);
  return { attention, visibleSessions };
}
export function cycleTarget(visible: Session[], id: string, back: boolean) {
  if (!visible.length) return;
  const index = visible.findIndex((session) => session.id === id);
  if (index < 0) return visible[back ? visible.length - 1 : 0].id;
  return visible[(index + (back ? -1 : 1) + visible.length) % visible.length]
    .id;
}
