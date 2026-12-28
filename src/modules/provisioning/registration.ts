import { linkSchema, setLink } from "../github/links.ts";
import { prepareFork } from "./fork.ts";
import {
  applyCommitToNewWorktree,
  type CommitImport,
} from "../git/cherryPick.ts";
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
    return (
      await this.provision(await root(path), label, provider, {
        source,
        initialDraft,
      })
    ).session;
  }
  async fork(source: string, tree: string, label: string) {
    const fork = await prepareFork(this.store, source, tree);
    return (
      await this.provision(
        fork.repo,
        label,
        this.store.get(source).provider ?? "codex",
        { fork },
      )
    ).session;
  }
  async importCommit(source: Session, selection: CommitImport) {
    const { session, importStatus } = await this.provision(
      source.repo,
      "Cherry-pick " + selection.commit.slice(0, 12),
      source.provider ?? "codex",
      { commitImport: selection },
    );
    return { session, status: importStatus ?? "stopped" };
  }
  private async provision(
    repo: string,
    label: string,
    provider: Provider,
    {
      fork,
      source,
      initialDraft,
      commitImport,
    }: {
      fork?: Awaited<ReturnType<typeof prepareFork>>;
      source?: PullRequestHead;
      initialDraft?: string;
      commitImport?: CommitImport;
    },
  ) {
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
                  "INSERT INTO pending_sessions(id,repo,cwd,name,base,provider,github_link) VALUES(?,?,?,?,?,?,?)",
                )
                .run(
                  id,
                  repo,
                  cwd,
                  name,
                  base,
                  provider,
                  source
                    ? JSON.stringify({
                        repo: source.repo,
                        number: source.number,
                        ci: "—",
                        unresolved: null,
                      })
                    : null,
                );
              if (fork)
                this.store.db
                  .prepare(
                    "INSERT INTO session_forks(child,source,tree,until) VALUES(?,?,?,?)",
                  )
                  .run(id, fork.source, fork.tree, fork.until);
              if (initialDraft)
                this.store.db
                  .prepare("INSERT INTO initial_drafts(sid,body) VALUES(?,?)")
                  .run(id, initialDraft);
            }),
          start,
        );
      const cwd = source
        ? await withPullRequestHead(repo, source, create)
        : await create(fork?.base ?? commitImport?.base);
      const importStatus = commitImport
        ? await applyCommitToNewWorktree(
            cwd,
            repo,
            id.slice(0, WORKTREE_ID_LENGTH),
            commitImport,
          )
        : undefined;
      return { session: await this.register(id), importStatus };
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
      this.store.db.prepare("DELETE FROM session_forks WHERE child=?").run(id);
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
        "SELECT id,repo,cwd,name,base,provider,github_link FROM pending_sessions WHERE id=?",
      )
      .get(id);
    if (!row) throw Error("復旧対象が見つかりません。");
    const pending: PendingSession = pendingSchema.parse(row);
    await assertOwner(
      pending.cwd,
      pending.repo,
      id.slice(0, WORKTREE_ID_LENGTH),
      "require-record",
    );
    await assertBaseCommit(pending.cwd, pending.base);
    const session: Session = { ...pending, state: "ready", archived: 0 };
    this.store.atomic(() => {
      this.store.add(session);
      if (row.github_link !== null)
        setLink(
          this.store.db,
          id,
          linkSchema.parse(JSON.parse(z.string().parse(row.github_link))),
        );
      this.removeRecord(id);
    });
    return session;
  }
}
