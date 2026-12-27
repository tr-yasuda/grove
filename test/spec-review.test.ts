import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Service } from "../src/service.ts";
import { Store, type Comment } from "../src/store.ts";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { quintLines } from "../specs/quintCli.ts";

const delivery = z.enum(["draft", "sending", "uncertain", "sent"]);
const modelReviews = new Map(
  z
    .array(
      z.tuple([
        z.string(),
        delivery,
        delivery,
        z.enum(["dispatched", "notDispatched"]),
        z.literal(""),
      ]),
    )
    .length(11)
    .parse(
      JSON.parse(
        quintLines("specs/Reviews.qnt::Reviews", "replayCases").join("\n"),
      ),
    )
    .map(([scenario, first, second, dispatch]) => [
      scenario,
      {
        deliveries: [first, second],
        dispatches: Number(dispatch === "dispatched"),
      },
    ]),
);

function agreeWithModel(
  scenario: string,
  notes: { delivery: string }[],
  dispatches?: number,
) {
  const expected = modelReviews.get(scenario);
  assert(expected, scenario);
  assert.deepEqual(
    notes.map((note) => note.delivery),
    expected.deliveries,
    scenario,
  );
  if (dispatches !== undefined)
    assert.equal(dispatches, expected.dispatches, scenario);
}

const opts = { timeout: 30000, skip: process.platform === "win32" };
const comment: Comment = {
  base: "base",
  target: "target",
  path: "x.ts",
  oldPath: "x.ts",
  code: "ok",
  text: "review",
  side: "new",
  start: 1,
  end: 1,
};
async function wait(done: () => boolean) {
  const deadline = Date.now() + 6000;
  while (!done()) {
    assert(Date.now() < deadline, "review scenario timed out");
    await sleep(15);
  }
}

test(
  "Reviews.qntに従って指摘位置を照合し、送信直前の競合、中断、結果不明時の再試行、完了を処理する",
  opts,
  async (testContext) => {
    const dir = mkdtempSync(join(tmpdir(), "grove-review-"));
    const repo = join(dir, "repo");
    mkdirSync(repo);
    const exe = join(dir, "codex");
    // Stryker が複製した TypeScript のファイルには実行権限がない。
    const peer = join(dir, "review.ts");
    writeFileSync(
      peer,
      readFileSync(join(import.meta.dirname, "../specs/fixtures/review.ts")),
      { mode: 0o700 },
    );
    symlinkSync(peer, exe);

    process.env.PATH = dir + delimiter + process.env.PATH;
    process.env.ADE_WORKTREES = join(dir, "trees");
    const log = join(dir, "requests");
    process.env.GROVE_REVIEW_TEST_LOG = log;
    writeFileSync(log, "");
    const calls = () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((v) => v === "dispatch").length;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, "x.ts"), "previous\n");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "initial");
    const path = join(dir, "state");
    let svc = new Service(path, () => {});
    testContext.onTestFinished(async () => {
      for (const task of svc.tasks.values()) {
        task.cancelled = true;
        task.agent.close();
      }
      await wait(() => svc.tasks.size === 0);
      svc.store.db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const s = await svc.api.create(repo, "Review");
    const id = s.id;
    writeFileSync(join(s.cwd, "x.ts"), "ok\n");
    const rev = (await svc.api.inspect(id)).rev;
    const note = { ...comment, base: s.base, target: rev };
    const notes = () => svc.api.detail(id).notes;
    const run = (mode: string, keys: string[], tokens: string[] = []) => {
      process.env.GROVE_REVIEW_SCENARIO = mode;
      svc.api.run(id, "", keys, undefined, tokens);
    };
    const idle = () => wait(() => !svc.tasks.has(id));
    svc.api.note(id, note);
    svc.api.note(id, { ...note, side: "old", code: "previous" });
    const keys = notes().map((n) => n.id);
    assert.throws(() => run("fail", [keys[0], keys[0]]));
    for (const bad of [
      { code: "forged" },
      { start: 0 },
      { end: 40 },
      { path: "other" },
      { side: "old" as const },
    ]) {
      svc.api.note(id, { ...note, ...bad });
      const key = notes()[2].id;
      const before = calls();
      run("complete", [...keys, key]);
      await idle();
      assert.equal(svc.store.get(id).state, "failed");
      assert(notes().every((n) => n.delivery === "draft"));
      agreeWithModel("invalidAnchor", notes().slice(0, 2), calls() - before);
      svc.api.discard(id, key);
    }
    let before = calls();
    run("edit", keys);
    await idle();
    assert.equal(svc.store.get(id).state, "failed");
    assert(notes().every((n) => n.delivery === "draft"));
    agreeWithModel("changedTarget", notes(), calls() - before);
    rmSync(join(s.cwd, "race.txt"));
    before = calls();
    run("pause", keys);
    await wait(() => readFileSync(log, "utf8").includes("paused"));
    svc.api.interrupt(id);
    await idle();
    assert.equal(calls(), 0);
    assert.equal(svc.store.get(id).state, "interrupted");
    assert(notes().every((n) => n.delivery === "draft"));
    agreeWithModel("cancelledBeforeSend", notes(), calls() - before);
    before = calls();
    run("disconnect", keys);
    await idle();
    assert.equal(calls(), 1);
    assert(notes().every((n) => n.delivery === "uncertain" && !n.sent));
    agreeWithModel("lost", notes(), calls() - before);
    const first = notes().map((n) => n.retryToken);
    svc.store.db.close();
    svc = new Service(path, () => {});
    assert.equal(svc.tasks.size, 0);
    agreeWithModel("reopenedUncertain", notes());
    before = calls();
    run("complete", keys);
    await idle();
    assert.equal(calls(), 1);
    agreeWithModel("staleConsent", notes(), calls() - before);
    before = calls();
    run("interrupt", keys, first);
    await wait(
      () =>
        calls() === before + 1 &&
        notes().every((n) => n.delivery === "sending"),
    );
    svc.api.interrupt(id);
    await idle();
    assert.equal(calls(), 2);
    assert.equal(svc.store.get(id).state, "interrupted");
    agreeWithModel("cancelledAfterSend", notes(), calls() - before);
    const fresh = notes().map((n) => n.retryToken);
    assert.notDeepEqual(fresh, first);
    before = calls();
    run("complete", keys, first);
    await idle();
    assert.equal(calls(), 2);
    agreeWithModel("staleConsent", notes(), calls() - before);
    before = calls();
    run("slowExit", keys, fresh);
    await wait(() => notes().every((n) => n.sent > 0 && n.delivery === "sent"));
    assert(svc.tasks.has(id));
    assert.equal(svc.store.get(id).state, "completed");
    agreeWithModel("completedBeforeExit", notes(), calls() - before);
    before = calls();
    assert.throws(() => svc.api.run(id, "duplicate"));
    svc.api.interrupt(id);
    await idle();
    assert.equal(calls(), 3);
    assert.equal(svc.store.get(id).state, "completed");
    agreeWithModel("completedAfterExit", notes(), calls() - before);
    run("complete", keys);
    await idle();
    assert.equal(calls(), 3);
    assert(notes().every((n) => n.delivery === "sent"));
  },
);
test(
  "SQLのコミット直前や直後に異常終了しても一括送信の一部だけが送信済みにならない",
  opts,
  (testContext) => {
    const dir = mkdtempSync(join(tmpdir(), "grove-crash-"));
    testContext.onTestFinished(() =>
      rmSync(dir, { recursive: true, force: true }),
    );
    for (const mode of ["before", "after"]) {
      const path = join(dir, mode);
      const store = new Store(path);
      store.add({
        id: "s",
        name: "Session",
        cwd: "cwd",
        repo: "repo",
        state: "ready",
        base: "base",
        archived: 0,
      });
      store.note("s", comment);
      store.note("s", comment);
      store.db.close();
      const source = `
 import {Store} from './src/store.ts'
 const store=new Store(process.argv[1])
 store.state('s','running')
 const notes=store.notes('s')
 store.beginReview('s',notes,[],'target','send')
 const crash=()=>process.kill(process.pid,'SIGKILL')
 if(process.argv[2]==='before'){
 store.db.function('crash',crash)
 store.db.exec("CREATE TEMP TRIGGER stop BEFORE UPDATE OF state ON sessions BEGIN SELECT crash(); END")
 }
 store.finish('s','completed',notes.map(n=>n.id))
 crash()
 `;
      const child = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", source, path, mode],
        { timeout: 6000 },
      );
      assert.equal(child.signal, "SIGKILL", child.stderr.toString());
      assert(!child.error);
      const recovered = new Store(path);
      assert.equal(
        recovered.get("s").state,
        mode === "before" ? "interrupted" : "completed",
      );
      assert.equal(recovered.notes("s").length, 2);
      assert(
        recovered
          .notes("s")
          .every((n) =>
            mode === "before"
              ? n.delivery === "uncertain" && n.retryToken && !n.sent
              : n.delivery === "sent" && n.sent > 0,
          ),
      );
      agreeWithModel(
        mode === "before" ? "crashBeforeCommit" : "crashAfterCommit",
        recovered.notes("s"),
      );
      recovered.db.close();
    }
  },
);
test("v1からの移行で送信済みの記録と中断された下書きを保護する", (testContext) => {
  const dir = mkdtempSync(join(tmpdir(), "grove-migration-"));
  testContext.onTestFinished(() =>
    rmSync(dir, { recursive: true, force: true }),
  );
  const path = join(dir, "db");
  const old = new DatabaseSync(path);
  old.exec(
    `CREATE TABLE sessions(id TEXT PRIMARY KEY,name TEXT,repo TEXT,cwd TEXT UNIQUE,base TEXT,state TEXT,thread TEXT,archived INTEGER DEFAULT 0);
CREATE TABLE notes(id TEXT PRIMARY KEY,sid TEXT REFERENCES sessions,body TEXT,sent INTEGER DEFAULT 0);
CREATE TABLE points(sid TEXT REFERENCES sessions,rev TEXT,label TEXT,time INTEGER);
INSERT INTO sessions(id,name,repo,cwd,base,state) VALUES('s','Session','repo','cwd','base','waiting');
PRAGMA user_version=1;`,
  );
  const saveLegacyNote = old.prepare("INSERT INTO notes VALUES(?,'s',?,?)");
  saveLegacyNote.run("n", JSON.stringify(comment), 0);
  saveLegacyNote.run("done", JSON.stringify(comment), 100);
  old.close();
  const recovered = new Store(path);
  assert.equal(recovered.get("s").state, "interrupted");
  assert.deepEqual(recovered.events("s"), []);
  assert.equal(recovered.notes("s")[0].text, comment.text);
  assert.deepEqual(
    recovered.notes("s").map((n) => n.delivery),
    ["uncertain", "sent"],
  );
  recovered.db.close();
});
