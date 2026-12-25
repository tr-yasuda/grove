import assert from "node:assert/strict";
// Opt-in two-turn acceptance check. Never invoked by pnpm test or CI.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";

if (
  process.argv[2] !== "--use-codex" ||
  process.env.GROVE_FAKE ||
  process.env.GROVE_BENCH
)
  throw Error("実サービスを使用します。docs/codex.md を確認してください。");
for (const name of Object.keys(process.env))
  if (/^GIT_/i.test(name)) delete process.env[name];
const dir = mkdtempSync(join(tmpdir(), "grove-live-"));
process.env.ADE_WORKTREES = join(dir, "trees");
const repo = join(dir, "repo");
mkdirSync(repo);
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
const connect = () => new Service(join(dir, "state.sqlite"), () => {});
let app: Service | undefined;
const TURN_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 100;
async function wait(id: string) {
  assert(app);
  const until = Date.now() + TURN_TIMEOUT_MS;
  while (app.tasks.has(id)) {
    if (app.api.detail(id).asks.length)
      throw Error(
        "承認・入力が必要です。試験は自動回答せず中断します。Grove の画面で確認してください。",
      );
    if (Date.now() > until) throw Error("180秒で試験を中断しました。");
    await pause(POLL_INTERVAL_MS);
  }
  const result = app.store.get(id);
  if (result.state !== "completed")
    throw Error(
      app.api.detail(id).events.findLast((e) => e.kind === "error")?.text ??
        result.state,
    );
  assert(result.thread);
  return result.thread;
}
try {
  git("init", "-q");
  writeFileSync(join(repo, "README.md"), "Grove integration check\n");
  git("add", "README.md");
  git(
    "-c",
    "user.name=Grove",
    "-c",
    "user.email=local@example.org",
    "commit",
    "-qm",
    "base",
  );
  app = connect();
  const { id, base } = await app.api.create(repo, "Live acceptance");
  app.api.run(
    id,
    'Create hello.ts containing exactly one line: export const greeting = "Hi". Do not commit or change other files.',
  );
  const thread = await wait(id);
  const { rev } = await app.api.inspect(id);
  const [c] = await app.api.changes(id, base, rev);
  assert.equal(c?.path, "hello.ts");
  const first = await app.api.diff(id, base, rev, c.path, c.oldPath);
  const code = first.after.trimEnd();
  assert.match(code, /^export const greeting = ["']Hi["'];?$/);
  app.api.note(id, {
    base,
    target: rev,
    path: c.path,
    oldPath: c.oldPath,
    start: 1,
    end: 1,
    side: "new",
    code,
    text: "Change the greeting to Hello, world! Do not commit.",
  });
  app.store.db.close();
  app = connect();
  const [note] = app.api.detail(id).notes;
  app.api.run(id, "", [note.id]);
  assert.equal(await wait(id), thread);
  const after = await app.api.inspect(id);
  const diff = await app.api.diff(id, rev, after.rev, c.path, c.path);
  assert.equal(diff.before, first.after);
  assert.match(diff.after, /Hello, world!/);
  app.store.db.close();
  app = connect();
  assert(app.api.detail(id).notes[0].sent > 0);
  assert.equal(git("status", "--porcelain").length, 0);
  logger.info("PASS Codexへの依頼とレビュー、セッションの再開、SQLiteへの保存");
} finally {
  if (app?.store.db.isOpen) {
    await app.shutdown();
    app.store.db.close();
  }
  rmSync(dir, { recursive: true, force: true });
}
