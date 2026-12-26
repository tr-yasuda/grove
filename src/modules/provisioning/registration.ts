import { providerSchema, type Provider } from "../sessions/session.ts";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import { assertBaseCommit, assertOwner, createTree, root } from "../../git.ts";
import type { Store, Session } from "../../store.ts";
import { type PullRequestHead, withPullRequestHead } from "../github/local.ts";

const WORKTREE_ID_LENGTH = 8;
const SESSION_LABEL_LENGTH = 6;
const pendingSchema = z.object({
  provider: providerSchema,
  id: z.uuid(),
  repo: z.string(),
  cwd: z.string(),
  name: z.string(),
  base: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
});
type PendingSession = z.infer<typeof pendingSchema>;

// Git and SQLite cannot commit together. Journal the exact checkout and
// starting commit before git worktree add. Never delete files on rollback.
export class SessionRegistration {
  private readonly store: Store;
  private readonly active = new Set<string>();
  constructor(store: Store) {
    this.store = store;
  }
  pending() {
    return this.store.db
      .prepare(
        "SELECT id,repo,cwd,name,base,provider FROM pending_sessions ORDER BY rowid DESC",
      )
      .all()
      .map((row) => pendingSchema.parse(row))
      .filter((session) => !this.active.has(session.id));
  }
  async create(
    path: string,
    label: string,
    provider: Provider = "codex",
    source?: PullRequestHead,
    initialDraft?: string,
  ) {
    const repo = await root(path);
    const id = randomUUID();
    const name =
      label.trim() ||
      `${basename(repo)} / ${id.slice(0, SESSION_LABEL_LENGTH)}`;
    this.active.add(id);
    try {
      const create = (start?: string) =>
        createTree(
          repo,
          id.slice(0, WORKTREE_ID_LENGTH),
          (cwd, base) =>
            this.store.atomic(() => {
              this.store.db
                .prepare(
                  "INSERT INTO pending_sessions(id,repo,cwd,name,base,provider) VALUES(?,?,?,?,?,?)",
                )
                .run(id, repo, cwd, name, base, provider);
              if (initialDraft)
                this.store.db
                  .prepare("INSERT INTO initial_drafts(sid,body) VALUES(?,?)")
                  .run(id, initialDraft);
            }),
          start,
        );
      if (source) await withPullRequestHead(repo, source, create);
      else await create();
      return await this.register(id);
    } finally {
      this.active.delete(id);
    }
  }
  async recover(id: string) {
    if (this.active.has(id)) throw Error("セッションを作成中です。");
    this.active.add(id);
    try {
      return await this.register(id);
    } finally {
      this.active.delete(id);
    }
  }
  forget(id: string) {
    if (this.active.has(id)) throw Error("セッションを作成中です。");
    this.store.atomic(() => {
      this.removeRecord(id);
      this.store.clearInitialDraft(id);
    });
  }
  private removeRecord(id: string) {
    const removal = this.store.db
      .prepare("DELETE FROM pending_sessions WHERE id=?")
      .run(id);
    if (removal.changes !== 1) throw Error("復旧対象が見つかりません。");
  }
  private async register(id: string): Promise<Session> {
    const row = this.store.db
      .prepare(
        "SELECT id,repo,cwd,name,base,provider FROM pending_sessions WHERE id=?",
      )
      .get(id);
    if (!row) throw Error("復旧対象が見つかりません。");
    const pending: PendingSession = pendingSchema.parse(row);
    await assertOwner(
      pending.cwd,
      pending.repo,
      id.slice(0, WORKTREE_ID_LENGTH),
    );
    await assertBaseCommit(pending.cwd, pending.base);
    const session: Session = { ...pending, state: "ready", archived: 0 };
    this.store.atomic(() => {
      this.store.add(session);
      this.removeRecord(id);
    });
    return session;
  }
}
