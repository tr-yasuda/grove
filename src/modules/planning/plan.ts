import { createHash } from "node:crypto";
import { z } from "zod";
import type { Store } from "../../store.ts";
import { launchAllowed, reaches } from "./policy.ts";

const edge = z.object({ task: z.string(), prerequisite: z.string() });
const row = z.object({ id: z.string(), last: z.int() });
export const planOperation = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read"), task: z.string() }),
  edge.extend({ kind: z.enum(["link", "unlink"]) }),
  z.object({
    kind: z.literal("start"),
    task: z.string(),
    limit: z.int().min(1).max(256),
    prompt: z
      .string()
      .max(64000)
      .refine((value) => value.trim().length > 0),
    revision: z.string(),
  }),
]);
type Hooks = {
  active: () => number;
  busy: (id: string) => boolean;
  run: (id: string, prompt: string) => void;
};

export function plan(
  store: Store,
  hooks: Hooks,
  op: z.infer<typeof planOperation>,
): {
  active: number;
  rows: {
    id: string;
    direct: string[];
    waiting: string[];
    outdated: string[];
    revision: string;
    busy: boolean;
  }[];
} {
  const graph = new Map<string, string[]>();
  const sessions = store.list();
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const latest = new Map(
    store.db
      .prepare(
        "SELECT id,COALESCE((SELECT MAX(seq) FROM events WHERE sid=sessions.id),0) AS last FROM sessions",
      )
      .all()
      .map((raw) => {
        const { id, last } = row.parse(raw);
        return [id, last] as const;
      }),
  );
  const checkpoints = new Map(
    store.db
      .prepare("SELECT sid AS id,MAX(rowid) AS last FROM points GROUP BY sid")
      .all()
      .map((raw) => {
        const { id, last } = row.parse(raw);
        return [id, last] as const;
      }),
  );
  for (const raw of store.db
    .prepare(
      "SELECT task,prerequisite FROM task_dependencies ORDER BY task,prerequisite",
    )
    .all()) {
    const { task, prerequisite } = edge.parse(raw);
    graph.set(task, [...(graph.get(task) ?? []), prerequisite]);
  }
  if (op.kind === "link" || op.kind === "unlink") {
    const a = store.get(op.task),
      b = store.get(op.prerequisite);
    if (hooks.busy(a.id) || a.archived)
      throw Error("実行中またはアーカイブ済みです。");
    if (op.kind === "link") {
      if (b.archived || reaches(graph, b.id, a.id))
        throw Error("循環する依存関係、またはアーカイブ済みです。");
      store.db
        .prepare(
          "INSERT OR IGNORE INTO task_dependencies(task,prerequisite) VALUES(?,?)",
        )
        .run(a.id, b.id);
    } else
      store.db
        .prepare(
          "DELETE FROM task_dependencies WHERE task=? AND prerequisite=?",
        )
        .run(a.id, b.id);
    return plan(store, hooks, { kind: "read", task: op.task });
  }
  const active = hooks.active();
  const rows = sessions
    .filter((s) => !s.archived && s.id === op.task)
    .map((s) => {
      const direct = graph.get(s.id) ?? [];
      const all = new Set(direct);
      for (const id of all)
        for (const ancestor of graph.get(id) ?? []) all.add(ancestor);
      const waiting = [...all].filter((id) => {
        const parent = byId.get(id);
        return (
          !parent ||
          parent.archived ||
          parent.state !== "completed" ||
          hooks.busy(id)
        );
      });
      const outdated = [...all].filter(
        (id) =>
          (latest.get(id) ?? 0) > (latest.get(s.id) ?? 0) ||
          (checkpoints.get(id) ?? 0) > (checkpoints.get(s.id) ?? 0),
      );
      const revision = createHash("sha256")
        .update(
          JSON.stringify([
            s.id,
            s.state,
            latest.get(s.id),
            checkpoints.get(s.id),
            direct,
            [...all].map((id) => [
              id,
              latest.get(id),
              checkpoints.get(id),
              graph.get(id),
            ]),
          ]),
        )
        .digest("hex");
      return {
        id: s.id,
        direct,
        waiting,
        outdated,
        revision,
        busy: hooks.busy(s.id),
      };
    });
  if (op.kind === "start") {
    const target = rows.find((r) => r.id === op.task);
    if (
      !target ||
      target.revision !== op.revision ||
      !launchAllowed(active, op.limit, target.waiting.length > 0, target.busy)
    )
      throw Error("依存先か実行枠が変わりました。再取得してください。");
    hooks.run(op.task, op.prompt);
    return plan(store, hooks, { kind: "read", task: op.task });
  }
  return { active, rows };
}
