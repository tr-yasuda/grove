import { z } from "zod";
import type { Store } from "../../store.ts";
import { assertOwner, assertBaseCommit } from "../git/worktrees.ts";
import { revision } from "../git/validation.ts";
import { gitText } from "../git/cli.ts";

const originSchema = z.object({
  source: z.string().min(1),
  name: z.string(),
  tree: z.string().transform(revision),
  until: z.int().nonnegative(),
});
export type ForkOrigin = z.infer<typeof originSchema>;
export function forkOrigin(store: Store, id: string) {
  const row = store.db
    .prepare(
      "SELECT source, sessions.name, tree, until FROM session_forks JOIN sessions ON sessions.id=source WHERE child=?",
    )
    .get(id);
  return row ? originSchema.parse(row) : undefined;
}
export function forkHistory(store: Store, id: string, cursor?: number) {
  const origin = forkOrigin(store, id);
  if (!origin) throw Error("分岐元がありません。");
  return store.events(origin.source, historyLimit(origin.until, cursor));
}
export function historyLimit(until: number, cursor?: number) {
  return Math.min(cursor ?? until, until);
}

// A tree alone cannot be checked out as a branch. Pin a new local commit
// to the original session base, never to the mutable HEAD of either checkout.
export async function prepareFork(store: Store, source: string, tree: string) {
  const session = store.get(source);
  revision(tree);
  const recorded = store.points(source).some((point) => point.rev === tree);
  if (!recorded)
    throw Error("このセッションのチェックポイントを選択してください。");
  await assertOwner(session.cwd, session.repo, source.slice(0, 8));
  await assertBaseCommit(session.repo, session.base);
  const kind = await gitText(session.repo, ["cat-file", "-t", tree]);
  if (kind !== "tree") throw Error("保存されたツリーではありません。");
  const base = revision(
    await gitText(session.repo, [
      "-c",
      "user.name=Grove",
      "-c",
      "user.email=grove@localhost",
      "commit-tree",
      tree,
      "-p",
      session.base,
      "-m",
      "chore: 選択したチェックポイントからセッションを分岐する",
    ]),
  );
  const until = z
    .int()
    .nonnegative()
    .parse(
      store.db
        .prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM events WHERE sid=?")
        .get(source)?.seq,
    );
  return { repo: session.repo, base, source, tree, until };
}
