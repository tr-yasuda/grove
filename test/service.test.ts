import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { afterAll, afterEach, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  accessSync,
  existsSync,
  constants,
  readFileSync,
  renameSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Service } from "../src/service.ts";

const root = mkdtempSync(join(tmpdir(), "grove-svc-"));
const repo = join(root, "repo");
const db = join(root, "app.sqlite");
const fixture = join(import.meta.dirname, "fixtures");
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
const opts = { timeout: 30000, skip: process.platform === "win32" };
if (!opts.skip) {
  accessSync(join(fixture, "codex"), constants.X_OK);
  vi.stubEnv("PATH", fixture + delimiter + process.env.PATH);
  vi.stubEnv("GROVE_FAKE", "1");
  vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "index.ts"), "// committed\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  writeFileSync(join(repo, "index.ts"), "// local changes\n");
}

async function until(condition: () => boolean) {
  const end = Date.now() + 15000;
  while (!condition()) {
    if (Date.now() > end)
      throw new Error(`Timed out waiting for ${String(condition)}`);
    await sleep(10);
  }
}
const service = () => new Service(db, () => {});

test(
  "作業ツリーを元に戻しても古い変更がステージに残っていることを検出する",
  opts,
  async () => {
    const app = service();
    try {
      const session = await app.api.create(repo, "Commit review");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: session.cwd, encoding: "utf8" });
      const initial = await app.api.inspect(session.id);
      writeFileSync(join(session.cwd, "index.ts"), "// stale change\n");
      git("add", "index.ts");
      assert.equal(
        (await app.api.inspect(session.id)).stagedChangesDiffer,
        false,
      );
      git("restore", "--source=HEAD", "--worktree", "index.ts");

      const checkout = await app.api.inspect(session.id);
      assert.deepEqual(
        await app.api.changes(session.id, session.base, checkout.rev),
        [],
      );
      assert.match(git("diff", "--cached"), /\+\/\/ stale change/);
      assert.equal(checkout.rev, initial.rev);
      assert.equal(checkout.stagedChangesDiffer, true);

      git("update-index", "--assume-unchanged", "index.ts");
      const flagged = await app.api.inspect(session.id);
      assert.equal(flagged.rev, initial.rev);
      assert.equal(flagged.stagedChangesDiffer, true);
      assert.match(git("ls-files", "-v", "index.ts"), /^h index\.ts/);
      assert.equal(git("show", ":index.ts"), "// stale change\n");
      git("update-index", "--no-assume-unchanged", "index.ts");

      git("add", "index.ts");
      writeFileSync(join(session.cwd, "next.ts"), "// unstaged\n");
      git("add", "-N", "next.ts");
      assert.equal(
        (await app.api.inspect(session.id)).stagedChangesDiffer,
        false,
      );
    } finally {
      app.store.db.close();
    }
  },
);

test(
  "ターンの並行実行、質問への回答、レビュー、版の比較を経てセッションを開き直せる",
  opts,
  async () => {
    let app = service();
    const a = await app.api.create(repo, "A");
    const b = await app.api.create(repo, "B");
    assert.notEqual(a.cwd, b.cwd);
    app.api.run(a.id, "create file");
    app.api.run(b.id, "approval");
    assert.throws(() => app.api.run(a.id, "duplicate"));
    assert.throws(() => app.api.archive(a.id, true));
    await until(
      () => !app.tasks.has(a.id) && app.api.detail(b.id).asks.length === 1,
    );
    assert.equal(app.store.get(a.id).state, "completed");
    assert.equal(app.store.get(b.id).state, "waiting");
    assert.equal(
      app.api.list().find(({ id }) => id === a.id)?.state,
      "completed",
    );
    assert.equal(
      app.api.list().find(({ id }) => id === b.id)?.state,
      "waiting",
    );
    assert.throws(() => app.api.discard(b.id, "review"), /実行中/);
    const ask = () => app.api.detail(b.id).asks[0].id;
    await assert.rejects(() => app.api.answer(a.id, ask(), "accept"));
    await app.api.answer(b.id, ask(), "decline");
    await until(() => app.api.detail(b.id).asks[0]?.kind === "input");
    const key = ask();
    await app.api.answer(b.id, key, "one");
    await assert.rejects(() => app.api.answer(b.id, key, "duplicate"));
    await app.api.answer(b.id, ask(), "two");
    await until(() => !app.tasks.has(b.id));
    assert.equal(app.store.get(b.id).state, "completed");
    assert.equal(
      (await app.api.inspect(b.id)).files.includes("hello.ts"),
      false,
    );
    const { rev } = await app.api.inspect(a.id);
    const [change] = await app.api.changes(a.id, a.base, rev);
    assert.equal(change.path, "hello.ts");
    const diff = await app.api.diff(
      a.id,
      a.base,
      rev,
      change.path,
      change.oldPath,
    );
    assert.equal(diff.before, "");
    assert.match(diff.after, /Hi/);
    const comment = {
      path: change.path,
      oldPath: change.oldPath,
      base: a.base,
      target: rev,
      side: "new" as const,
      start: 1,
      end: 1,
      code: diff.after,
      text: "Use Hello, world!",
    };
    app.api.note(a.id, comment);
    const note = app.api.detail(a.id).notes[0];
    app.store.db.close();
    app = service();
    assert.equal(app.store.get(a.id).thread, "fixture-thread");
    app.api.run(a.id, "", [note.id]);
    await until(() => !app.tasks.has(a.id));
    assert.equal(app.store.get(a.id).state, "completed");
    const updated = await app.api.inspect(a.id);
    const second = await app.api.diff(
      a.id,
      rev,
      updated.rev,
      change.path,
      change.oldPath,
    );
    assert.equal(second.before, diff.after);
    assert.match(second.after, /Hello, world!/);
    assert.equal(
      readFileSync(join(repo, "index.ts"), "utf8"),
      "// local changes\n",
    );
    assert.throws(() => app.api.rename(a.id, " \t "), /名前を入力/);
    assert.equal(app.api.list().find(({ id }) => id === a.id)?.name, "A");
    app.api.rename(a.id, "  Revision  ");
    assert.equal(
      app.api.list().find(({ id }) => id === a.id)?.name,
      "Revision",
    );
    app.api.archive(b.id, true);
    app.store.db.close();
    app = service();
    const history = app.api.detail(a.id);
    assert(history.notes[0].sent > 0);
    assert(
      history.events.some(
        (e) => e.kind === "user" && e.text.includes(note.text),
      ),
    );
    assert(history.points.some((point) => point.rev === updated.rev));
    assert.equal(app.store.get(a.id).name, "Revision");
    assert.throws(() => app.api.run(b.id, "archived"));
    app.api.note(a.id, comment);
    const stale = app.api.detail(a.id).notes[1];
    app.api.run(a.id, "", [stale.id]);
    await until(() => !app.tasks.has(a.id));
    assert.equal(app.store.get(a.id).state, "failed");
    assert.equal(app.api.detail(a.id).notes[1].sent, 0);
    assert.equal((await app.api.inspect(a.id)).rev, updated.rev);
    app.store.db.close();
  },
);

test(
  "中断とプロバイダーの異常終了を処理し、再起動時にセッションを復旧する",
  opts,
  async () => {
    let app = service();
    const { id } = await app.api.create(repo, "Recovery");
    app.api.run(id, "interrupt");
    await until(() =>
      app.api.detail(id).events.some((e) => e.kind === "delta"),
    );
    app.api.interrupt(id);
    await until(() => !app.tasks.has(id));
    assert.equal(app.store.get(id).state, "interrupted");
    app.api.run(id, "disconnect");
    await until(() => !app.tasks.has(id));
    assert.equal(app.store.get(id).state, "failed");
    for (const state of ["running", "waiting"] as const) {
      app.store.state(id, state);
      app.store.db.close();
      app = service();
      assert.equal(app.store.get(id).state, "interrupted");
      assert.equal(app.api.detail(id).asks.length, 0);
    }
    app.store.db.close();
  },
);

test(
  "PTYがセッションの作業ディレクトリで起動し、シェルへの入力を受け付ける",
  opts,
  async () => {
    const { Shells } = await import("../src/modules/terminal/shell.ts");
    const { branchTip, info } = await import("../src/git.ts");
    const app = service();
    const s = await app.api.create(repo, "Terminal");
    const meta = await info(s.cwd);
    assert.equal((await branchTip(s.cwd, meta.branch)).hash, s.base);
    await assert.rejects(branchTip(s.cwd, "--all"));
    let log = "";
    const shells = new Shells(app.store, (id, data) => {
      if (id === s.id) log += data;
    });
    const prior = process.env.SHELL;
    vi.stubEnv("SHELL", "/bin/sh");
    try {
      await assert.rejects(shells.attach(s.id, 90, 20, true), /開き直/);
      await assert.rejects(
        shells.attach(s.id, 0, 20),
        /無効なターミナルサイズ/,
      );
      await assert.rejects(
        shells.attach(s.id, 90, 4097),
        /無効なターミナルサイズ/,
      );
      await assert.rejects(
        shells.attach(s.id, 90.5, 20),
        /無効なターミナルサイズ/,
      );
      assert.throws(() => shells.input(s.id, "echo"), /開き直/);
      await Promise.all([
        shells.attach(s.id, 90, 20, false, "first-view"),
        shells.attach(s.id, 100, 30, false, "second-view"),
      ]);
      await shells.attach(s.id, 100, 30, true);
      assert.throws(
        () => shells.input(s.id, "x".repeat(1_048_577)),
        /無効なターミナル入力/,
      );
      shells.input(s.id, 'printf "GROVE[%s]\\n" "$PWD"\r');
      await until(() => log.includes(`GROVE[${s.cwd}]`));
      shells.input(s.id, 'printf "PTY_SIZE[%s]\\n" "$(stty size)"\r');
      await until(() => log.includes("PTY_SIZE[30 100]"));
      await shells.close();
      assert.match(log, /シェルが終了/);
      await assert.rejects(shells.attach(s.id, 90, 20), /終了/);
    } finally {
      await shells.close();
      app.store.db.close();
      vi.stubEnv("SHELL", prior);
    }
  },
);

test(
  "プロバイダーが失敗すると、バッファ内の出力に続いてエラーがログに残る",
  opts,
  async () => {
    const app = service();
    try {
      const { id } = await app.api.create(repo, "Failure");
      app.api.run(id, "fail");
      await until(() => !app.tasks.has(id));
      assert.deepEqual(
        app.store.events(id).map((e) => e.kind),
        ["user", "delta", "error"],
      );
    } finally {
      app.store.db.close();
    }
  },
);

test(
  "ストリームの保存中に一時的なエラーが起きてもプロバイダーの終了後に原因が残る",
  opts,
  async () => {
    const app = service();
    try {
      const { id } = await app.api.create(repo, "Output");
      const log = app.store.log.bind(app.store);
      let injected = false;
      vi.spyOn(app.store, "log").mockImplementation(
        (sid: string, kind: string, text: string) => {
          if (kind === "delta" && !injected) {
            injected = true;
            throw Error("fixture storage write failed");
          }
          return log(sid, kind, text);
        },
      );
      app.api.run(id, "interrupt");
      await until(() => !app.tasks.has(id));
      assert(injected);
      assert.equal(app.store.get(id).state, "failed");
      const events = app.store.events(id);
      assert.deepEqual(
        events.map((e) => e.kind),
        ["user", "delta", "error"],
      );
      assert.match(events[2].text, /fixture storage write failed/);
    } finally {
      app.store.db.close();
    }
  },
);

test(
  "中断するとプロバイダーの終了を待たずに未回答の承認要求を取り下げる",
  opts,
  async () => {
    const app = service();
    try {
      const { id } = await app.api.create(repo, "Cancel approval");
      app.api.run(id, "interrupt approval");
      await until(() => app.api.detail(id).asks.length === 1);
      const requestId = app.api.detail(id).asks[0].id;
      assert.equal(app.store.get(id).state, "waiting");
      app.api.interrupt(id);
      assert.deepEqual(app.api.detail(id).asks, []);
      assert.equal(app.store.get(id).state, "running");
      await assert.rejects(() => app.api.answer(id, requestId, "accept"));
      assert.throws(() => app.api.run(id, "new turn"));
      await until(() => !app.tasks.has(id));
      assert.equal(app.store.get(id).state, "interrupted");
    } finally {
      await app.shutdown();
      app.store.db.close();
    }
  },
);
test(
  "終了時は新規依頼を拒否し、並行ターンの終了を待ってプロファイルを解放する",
  opts,
  async () => {
    const app = service();
    const sessions = await Promise.all(
      ["stop", "wait"].map((name) => app.api.create(repo, name)),
    );
    for (const s of sessions) app.api.run(s.id, "interrupt");
    await until(() => sessions.every((s) => !!app.store.get(s.id).thread));
    const done = app.shutdown();
    await assert.rejects(app.api.create(repo, "late"), /終了中/);
    await done;
    for (const s of sessions) {
      assert.throws(() => app.api.run(s.id, "late"), /終了中/);
      assert.equal(app.store.get(s.id).state, "interrupted");
      assert(app.store.events(s.id).some((e) => e.text.includes("Working")));
      assert(app.store.points(s.id).some((p) => p.label === "After"));
    }
    assert.equal(app.tasks.size, 0);
    app.store.db.close();
  },
);
test(
  "履歴の更新では新しい会話だけを転送し、索引の件数上限を守る",
  opts,
  async () => {
    const app = service();
    try {
      const { id } = await app.api.create(repo, "history");
      app.store.atomic(() => {
        for (let n = 0; n < 10_010; n++)
          app.store.log(id, "delta", `event${n}`);
      });
      const all = app.api.history();
      assert.equal(all.length, 10_000);
      assert.equal(all.at(-1)?.text, "event10");
      const cursor = all[0].seq;
      assert.deepEqual(app.api.history(cursor), []);
      app.store.log(id, "command", "not a message");
      app.store.log(id, "user", "追加");
      assert.deepEqual(
        app.api.history(cursor).map((r) => r.text),
        ["追加"],
      );
    } finally {
      app.store.db.close();
    }
  },
);

test(
  "同じ作業先の読み込みは先行する保存を待ち、別の作業先の読み込みは先に完了する",
  opts,
  async () => {
    const { withWorktreeLock } =
      await import("../src/modules/git/serialize.ts");
    const app = service();
    try {
      const active = await app.api.create(repo, "保存中");
      const independent = await app.api.create(repo, "別作業");
      const path = "index.ts";
      const base = await app.api.read(active.id, path);
      const submitted = "// 変更後\n";
      let write!: Promise<void>;
      let reload!: Promise<string>;
      await withWorktreeLock(active.cwd, async () => {
        write = app.api.write(active.id, path, base, submitted);
        reload = app.api.read(active.id, path);
        assert.equal(await app.api.read(independent.id, path), base);
      });
      await write;
      assert.equal(await reload, submitted);
    } finally {
      await app.shutdown();
      app.store.db.close();
    }
  },
);

test.each([
  ["no newline", "completed"],
  ["no result", "failed"],
])(
  "Claude Code が標準出力を閉じて入力の終了を待っても実行枠を解放する（%s）",
  opts,
  async (prompt, expected) => {
    const app = service();
    const { id } = await app.api.create(repo, "Claude", "claude");
    app.api.run(id, prompt);
    try {
      await until(() => !app.tasks.has(id));
      assert.equal(app.store.get(id).state, expected);
    } finally {
      if (app.tasks.has(id)) app.api.interrupt(id);
      await until(() => !app.tasks.has(id));
      app.store.db.close();
    }
  },
);

test.each(["通常終了", "終了待ちで中断", "終了タイムアウト"])(
  "Claude Code で承認し、再起動後に同じ会話へ送ったレビューを送信済みに保つ（%s）",
  opts,
  async (exit) => {
    let app = service();
    const { id, base, cwd } = await app.api.create(repo, "Claude", "claude");
    assert.equal(app.store.get(id).provider, "claude");
    app.api.run(id, "create");
    await until(() => !app.tasks.has(id) || app.api.detail(id).asks.length > 0);
    const [ask] = app.api.detail(id).asks;
    assert.ok(ask, "Claude Code がファイルの書き込み許可を求める");
    assert.match(ask.text, /hello.ts/);
    await app.api.answer(id, ask.id, "accept");
    await until(() => !app.tasks.has(id));
    assert.equal(app.store.get(id).state, "completed");
    const { rev } = await app.api.inspect(id);
    app.api.note(id, {
      path: "hello.ts",
      oldPath: "hello.ts",
      base,
      target: rev,
      side: "new",
      start: 1,
      end: 1,
      code: "Hi",
      text:
        exit === "通常終了" ? "change greeting" : "change greeting, slow exit",
    });
    const [note] = app.api.detail(id).notes;
    const thread = app.store.get(id).thread;
    assert.ok(thread);
    app.store.db.close();
    app = service();
    assert.equal(app.store.get(id).thread, thread);
    app.api.run(id, "", [note.id]);
    if (exit !== "通常終了") {
      await until(
        () => existsSync(join(cwd, "stdin-closed")) || !app.tasks.has(id),
      );
      assert.ok(app.tasks.has(id));
      assert.equal(app.store.get(id).state, "completed");
      assert.equal(app.api.detail(id).notes[0].delivery, "sent");
      assert.throws(() => app.api.run(id, "duplicate"));
      if (exit === "終了待ちで中断") app.api.interrupt(id);
    }
    await until(() => !app.tasks.has(id));
    assert.equal(app.store.get(id).state, "completed");
    assert.equal(app.api.detail(id).notes[0].delivery, "sent");
    assert.ok(app.api.detail(id).notes[0].sent);
    assert.equal(readFileSync(join(cwd, "hello.ts"), "utf8"), "Hello");
    app.store.db.close();
  },
);

test(
  "Claude の API 認証では送信せず、中断後の承認を別セッションや次の依頼に再利用しない",
  opts,
  async () => {
    const app = service();
    const claudeSession = await app.api.create(repo, "Claude", "claude");
    const codexSession = await app.api.create(repo, "Codex");
    vi.stubEnv("GROVE_FAKE_AUTH", "api_key");
    try {
      app.api.run(claudeSession.id, "blocked");
      await until(() => !app.tasks.has(claudeSession.id));
      assert.equal(app.store.get(claudeSession.id).state, "failed");
      assert.equal(app.store.get(claudeSession.id).thread, null);
      assert.ok(
        app.api
          .detail(claudeSession.id)
          .events.some((e) => e.kind === "error" && e.text.includes("API")),
      );
    } finally {
      vi.stubEnv("GROVE_FAKE_AUTH", undefined);
    }
    app.api.run(claudeSession.id, "test");
    app.api.run(codexSession.id, "create file");
    await until(
      () =>
        app.api.detail(claudeSession.id).asks.length === 1 &&
        !app.tasks.has(codexSession.id),
    );
    const [ask] = app.api.detail(claudeSession.id).asks;
    assert.equal(app.store.get(codexSession.id).state, "completed");
    await assert.rejects(
      app.api.answer(codexSession.id, ask.id, "accept"),
      /期限/,
    );
    app.api.interrupt(claudeSession.id);
    await until(() => !app.tasks.has(claudeSession.id));
    assert.equal(app.store.get(claudeSession.id).state, "interrupted");
    await assert.rejects(
      app.api.answer(claudeSession.id, ask.id, "accept"),
      /期限/,
    );
    assert.equal(
      (await app.api.inspect(claudeSession.id)).files.includes("hello.ts"),
      false,
    );
    app.store.db.close();
  },
);

test(
  "UTF-8 で表せないパスと同じ表示の通常ファイルを区別して差分を開く",
  { skip: process.platform !== "linux" },
  async () => {
    const app = service();
    try {
      const { id, cwd, base } = await app.api.create(repo, "パスの比較");
      const raw = Buffer.concat([
        Buffer.from(cwd + "/bad-"),
        Buffer.from([255]),
      ]);
      const label = "bad-\\xff";
      writeFileSync(raw, "raw");
      execFileSync("git", ["add", "."], { cwd });
      writeFileSync(join(cwd, label), "literal");
      const checkout = await app.api.inspect(id);
      assert.deepEqual(checkout.files, [label, "index.ts"]);
      assert.deepEqual(checkout.unsupportedPaths, [label]);
      const changes = await app.api.changes(id, base, checkout.rev, true);
      assert.equal(changes.length, 2);
      const blocked = changes.find(
        (change) => change.unsupportedLabel === label,
      );
      assert.ok(blocked);
      assert.equal(blocked.version, undefined);
      assert.equal(blocked.path, "");
      const valid = changes.find((change) => change.path === label);
      assert.ok(valid?.version);
      assert.deepEqual(
        await app.api.diff(id, base, checkout.rev, valid.path, valid.oldPath),
        { before: "", after: "literal" },
      );
      assert.equal(readFileSync(raw, "utf8"), "raw");
    } finally {
      app.store.db.close();
    }
  },
);

test(
  "読めない名前の追跡ファイルが未変更なら比較に含めず、変更・改名・削除は見落とさない",
  { skip: process.platform !== "linux" },
  async () => {
    const app = service();
    try {
      const { id, cwd } = await app.api.create(repo, "改名");
      const raw = Buffer.concat([Buffer.from(cwd + "/a"), Buffer.from([254])]);
      writeFileSync(raw, "one");
      execFileSync("git", ["add", "."], { cwd });
      const base = (await app.api.inspect(id)).rev;
      writeFileSync(join(cwd, "index.ts"), "updated");
      const compare = async () =>
        app.api.changes(id, base, (await app.api.inspect(id)).rev, true);
      assert.deepEqual(
        (await compare()).map((change) => change.path),
        ["index.ts"],
      );
      writeFileSync(raw, "two");
      const target = (await app.api.inspect(id)).rev;
      assert.deepEqual(await app.api.partialPaths(id, target), [
        { escaped: "a\\xfe" },
        "index.ts",
      ]);
      assert.equal(
        (await compare()).find((change) => change.unsupportedLabel)?.status,
        "M",
      );
      writeFileSync(raw, "one");
      renameSync(raw, join(cwd, "renamed"));
      const rename = (await compare()).find((change) => change.status === "R");
      assert.equal(rename?.unsupportedLabel, 'a\\xfe → "renamed"');
      assert.equal(rename?.path, "");
      renameSync(join(cwd, "renamed"), join(root, "moved"));
      assert.equal(
        (await compare()).find((change) => change.status === "D")
          ?.unsupportedLabel,
        "a\\xfe",
      );
    } finally {
      app.store.db.close();
    }
  },
);
