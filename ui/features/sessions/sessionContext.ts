import type { Session } from "../../../src/store.ts";

type SessionLocation = Pick<Session, "id" | "repo" | "cwd" | "name">;

function groupSessions(
  sessions: SessionLocation[],
  field: "name" | "repo" | "cwd",
) {
  const groups = new Map<string, SessionLocation[]>();
  for (const session of sessions) {
    const key = session[field];
    const group = groups.get(key);
    if (group) group.push(session);
    else groups.set(key, [session]);
  }
  return groups;
}

// Keep the shortest common display depth that distinguishes all locations.
function suffixes(locations: Map<string, SessionLocation[]>) {
  const paths = Array.from(locations.keys(), (path) => path.split(/[\\/]/));
  let depth = 1;
  let labels = paths.map((path) => path.slice(-depth).join("/"));
  while (
    new Set(labels).size < paths.length &&
    paths.some((path) => path.length > depth)
  ) {
    depth++;
    labels = paths.map((path) => path.slice(-depth).join("/"));
  }
  return labels;
}

export function sessionContexts(sessions: SessionLocation[]) {
  const contexts = new Map<string, string>();
  for (const group of groupSessions(sessions, "name").values()) {
    if (group.length < 2) continue;
    const byRepository = groupSessions(group, "repo");
    const repositories = suffixes(byRepository);
    let repoIndex = 0;
    for (const related of byRepository.values()) {
      const label = repositories[repoIndex++];
      if (related.length === 1) {
        contexts.set(related[0].id, label);
        continue;
      }
      const byTree = groupSessions(related, "cwd");
      const worktrees = suffixes(byTree);
      let treeIndex = 0;
      for (const shared of byTree.values()) {
        const tree = worktrees[treeIndex++];
        for (const session of shared)
          contexts.set(
            session.id,
            [label, tree, ...(shared.length > 1 ? [session.id] : [])].join(
              " · ",
            ),
          );
      }
    }
  }
  return contexts;
}
