import { DatabaseSync } from "node:sqlite";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { test, type TestContext } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import { Service } from "../src/service.ts";
import { Store } from "../src/store.ts";

const opts = { timeout: 30_000, skip: process.platform === "win32" };
const fixture = join(import.meta.dirname, "fixtures");
process.env.PATH = fixture + delimiter + process.env.PATH;
process.env.GROVE_FAKE = "1";
async function workspace(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-outcomes-"));
  const repo = join(root, "repo");
  process.env.ADE_WORKTREES = join(root, "trees");
  const database = join(root, "state.sqlite");
  const service = new Service(database, () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    if (service.store.db.isOpen) service.store.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "initial.ts"), "// initial\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const { id } = await service.api.create(repo, "Test");
  return { service, id, database };
}
async function idle(service: Service, id: string) {
  const deadline = Date.now() + 15_000;
  while (service.tasks.has(id)) {
    assert(Date.now() < deadline, "turn did not release");
    await sleep(10);
  }
}
test("SQLiteの容量不足で自動ロールバックされても、元の失敗原因を保持する", () => {
  const store = new Store(":memory:");
  try {
    store.db.exec("PRAGMA max_page_count=1");
    assert.throws(
      () =>
        store.atomic(() =>
          store.db.exec("INSERT INTO events (text) VALUES (zeroblob(1048576))"),
        ),
      /database or disk is full/,
    );
    assert.equal(store.db.isTransaction, false);
  } finally {
    store.db.close();
  }
});
test(
  "依頼文と開始状態の保存が完了してから実行の受け付けを通知する",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    const { db } = service.store;
    db.exec("PRAGMA max_page_count=1");
    assert.throws(
      () => service.api.run(id, "x".repeat(1024 * 1024)),
      /database or disk is full/,
    );
    assert.equal(service.store.get(id).state, "ready");
    assert.equal(service.tasks.size, 0);
    assert.deepEqual(service.store.events(id), []);
    db.exec("PRAGMA max_page_count=10000");
    service.api.run(id, "try again");
    assert.equal(service.store.events(id)[0].text, "try again");
    await idle(service, id);
    assert.equal(service.store.get(id).state, "completed");
    assert.equal(
      service.store.events(id).filter((event) => event.kind === "user").length,
      1,
    );
  },
);
test(
  "入力履歴と対応する受付 ID を同時に確定してから実行する",
  opts,
  async (context) => {
    const { service, id, database } = await workspace(context);
    const attempt = "00000000-0000-4000-8000-000000000001";
    const other = "00000000-0000-4000-8000-000000000002";
    const prompt = "try again";
    service.store.db
      .exec(`CREATE TRIGGER deny_prompt_receipt BEFORE INSERT ON prompt_submissions
      BEGIN SELECT RAISE(ABORT, 'receipt failed'); END;`);
    assert.throws(
      () => service.api.submitPrompt(id, prompt, attempt),
      /receipt failed/,
    );
    assert.equal(service.api.promptAccepted(id, attempt), false);
    assert.deepEqual(service.store.events(id), []);
    assert.equal(service.store.get(id).state, "ready");
    service.store.db.exec("DROP TRIGGER deny_prompt_receipt");

    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    dispatchDesktopRequest(handlers, "submitPrompt", [id, prompt, attempt]);
    const reopened = new DatabaseSync(database, { readOnly: true });
    try {
      const receipt = reopened
        .prepare("SELECT submission_id FROM prompt_submissions WHERE sid=?")
        .get(id);
      assert.equal(receipt?.submission_id, attempt);
      const event = reopened
        .prepare("SELECT text FROM events WHERE sid=? AND kind='user'")
        .get(id);
      assert.equal(event?.text, prompt);
    } finally {
      reopened.close();
    }
    assert.equal(
      dispatchDesktopRequest(handlers, "promptAccepted", [id, attempt]),
      true,
    );
    assert.equal(
      dispatchDesktopRequest(handlers, "promptAccepted", [id, other]),
      false,
    );
    await idle(service, id);
    assert.throws(
      () => service.api.submitPrompt(id, prompt, attempt),
      /UNIQUE/,
    );
    assert.equal(
      service.store.events(id).filter((event) => event.kind === "user").length,
      1,
    );
  },
);
test(
  "空の依頼やビルドと同時の依頼を受理せず、承認待ちの実行中は結果だけの再保存を拒否する",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    assert.throws(
      () => service.api.run(id, " \t\n "),
      /依頼を入力してください/,
    );
    assert.throws(
      () => service.api.run(id, "修正してください", [], "build"),
      /タスクと依頼は同時に送れません/,
    );
    assert.equal(service.store.get(id).state, "ready");
    assert.equal(service.tasks.has(id), false);
    assert.deepEqual(service.store.events(id), []);

    service.api.run(id, "approval");
    while (service.api.detail(id).asks.length === 0) {
      context.signal.throwIfAborted();
      await sleep(10);
    }
    const { asks } = service.api.detail(id);
    assert.throws(() => service.api.retryOutcome(id), /保存を再試行できません/);
    assert.deepEqual(service.api.detail(id).asks, asks);
    assert.equal(service.store.get(id).state, "waiting");
    service.api.interrupt(id);
    await idle(service, id);
    assert.equal(service.store.get(id).state, "interrupted");
    assert.deepEqual(service.api.detail(id).asks, []);
  },
);

test(
  "作業ツリーの位置がファイルに変わったら依頼を履歴に残して実行を止め、復元後に再開できる",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    const { cwd } = service.store.get(id);
    const moved = `${cwd}-moved`;
    renameSync(cwd, moved);
    writeFileSync(cwd, "別のファイル");
    try {
      service.api.run(id, "create");
      await idle(service, id);
      assert.equal(service.store.get(id).state, "failed");
      assert.equal(service.store.get(id).thread, null);
      assert.equal(readFileSync(cwd, "utf8"), "別のファイル");
      assert.ok(
        service.store
          .events(id)
          .some((event) => event.kind === "user" && event.text === "create"),
      );
      assert.ok(
        service.store
          .events(id)
          .some(
            (event) =>
              event.kind === "error" && /ルートが移動/.test(event.text),
          ),
      );
    } finally {
      unlinkSync(cwd);
      renameSync(moved, cwd);
    }
    service.api.run(id, "create");
    await idle(service, id);
    assert.equal(service.store.get(id).state, "completed");
    assert.match(readFileSync(join(cwd, "hello.ts"), "utf8"), /Hi/);
  },
);

const rejectTerminalWrites = `CREATE TEMP TRIGGER reject_terminal BEFORE UPDATE OF state ON sessions
 WHEN NEW.state IN ('failed','completed','interrupted')
 BEGIN SELECT RAISE(ABORT, 'terminal write blocked'); END;`;
test(
  "実行結果の保存に失敗しても、ターンを再実行せずに保存だけを再試行できる",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    const { db } = service.store;
    db.exec(rejectTerminalWrites);
    service.api.run(id, "create");
    await idle(service, id);
    assert.equal(service.store.get(id).state, "running");
    assert.equal(service.api.list()[0].state, "failed");
    assert.equal(service.hasPendingOutcomes, true);
    assert.equal(service.api.detail(id).pendingOutcome, true);
    assert.throws(() => service.api.run(id, "retry without recovery"));
    assert.throws(() => service.api.retryOutcome(id), /terminal write blocked/);
    assert.equal(service.api.detail(id).pendingOutcome, true);
    db.exec("DROP TRIGGER reject_terminal");
    service.api.retryOutcome(id);
    assert.equal(service.store.get(id).state, "completed");
    assert.ok(!service.api.detail(id).pendingOutcome);
    assert.equal(service.hasPendingOutcomes, false);
    assert.equal(
      service.store.events(id).filter((event) => event.kind === "user").length,
      1,
    );
    assert.throws(() => service.api.retryOutcome(id));
  },
);
async function pendingReview(service: Service, id: string) {
  const session = service.store.get(id);
  const { db } = service.store;
  writeFileSync(join(session.cwd, "initial.ts"), "// revision\n");
  const { rev } = await service.api.inspect(id);
  service.api.note(id, {
    path: "initial.ts",
    oldPath: "initial.ts",
    side: "new",
    start: 1,
    end: 1,
    base: session.base,
    target: rev,
    code: "// revision",
    text: "Fix this line",
  });
  const [note] = service.store.notes(id);
  db.exec(rejectTerminalWrites);
  service.api.run(id, "", [note.id]);
  await idle(service, id);
  assert.equal(service.store.notes(id)[0].delivery, "sending");
  return note;
}
test(
  "レビュー結果を確定できずに再起動した場合、自動で再送せず改めて同意を求める",
  opts,
  async (context) => {
    const { service, id, database } = await workspace(context);
    await pendingReview(service, id);
    assert.equal(service.api.detail(id).pendingOutcome, true);
    service.store.db.close();
    const reopened = new Service(database, () => {});
    try {
      assert.equal(reopened.store.get(id).state, "interrupted");
      assert.ok(!reopened.api.detail(id).pendingOutcome);
      assert.equal(reopened.tasks.size, 0);
      const [recoveredNote] = reopened.store.notes(id);
      assert.equal(recoveredNote.delivery, "uncertain");
      assert.ok(recoveredNote.retryToken);
      assert.equal(reopened.hasPendingOutcomes, false);
      assert.equal(
        reopened.store.events(id).filter((event) => event.kind === "user")
          .length,
        1,
      );
    } finally {
      reopened.store.db.close();
    }
  },
);

test(
  "レビュー結果の保存を再試行すると、再送せずに元の送信対象の状態を確定する",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    const note = await pendingReview(service, id);
    const { db } = service.store;
    assert.throws(() => service.api.discard(id, note.id));
    assert.throws(() => service.api.run(id, "", [note.id]));
    db.exec("DROP TRIGGER reject_terminal");
    service.api.retryOutcome(id);
    assert.equal(service.store.notes(id)[0].delivery, "sent");
    assert.equal(
      service.store.events(id).filter((event) => event.kind === "user").length,
      1,
    );
  },
);

test(
  "イベントの書き込みが失敗し続けても、手動で再試行できるように未保存の出力を順序どおり保持する",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    const { db } = service.store;
    db.exec(`CREATE TEMP TRIGGER reject_output BEFORE INSERT ON events
 WHEN NEW.kind IN ('delta','error')
 BEGIN SELECT RAISE(ABORT, 'blocked output'); END;`);
    service.api.run(id, "interrupt");
    await idle(service, id);
    assert.equal(service.api.detail(id).pendingOutcome, true);
    db.exec("DROP TRIGGER reject_output");
    service.api.retryOutcome(id);
    const events = service.store.events(id);
    assert.deepEqual(
      events.map((event) => event.kind),
      ["user", "delta", "error"],
    );
    assert.match(events[1].text, /Working/);
    assert.match(events[2].text, /blocked output/);
    assert.equal(service.store.get(id).state, "failed");
  },
);

test(
  "終了時に中断状態の保存に失敗しても、エージェントを再起動せずに保存を再試行できる",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    const { db } = service.store;
    db.exec(rejectTerminalWrites);
    service.api.run(id, "cancel at shutdown");
    assert.throws(() => service.retryAfterShutdown(), /終了していません/);
    await service.shutdown();
    assert.equal(service.hasPendingOutcomes, true);
    assert.throws(() => service.retryAfterShutdown(), /terminal write blocked/);
    db.exec("DROP TRIGGER reject_terminal");
    service.retryAfterShutdown();
    assert.equal(service.hasPendingOutcomes, false);
    assert.equal(service.store.get(id).state, "interrupted");
    assert.equal(
      service.store.events(id).filter((event) => event.kind === "user").length,
      1,
    );
  },
);

test(
  "SQLiteが書き込みを拒否しても、承認要求と複数の質問への回答を再試行できる",
  opts,
  async (context) => {
    const { service, id } = await workspace(context);
    const { db } = service.store;
    const pending = () => service.api.detail(id).asks;
    const waitForPrompt = async () => {
      const deadline = Date.now() + 5000;
      while (!pending().length) {
        assert(Date.now() < deadline, "missing prompt");
        await sleep(10);
      }
      return pending()[0];
    };
    const rejectAnswer = () =>
      db.exec(`CREATE TEMP TRIGGER fail_answer BEFORE UPDATE OF state ON sessions
      WHEN NEW.state='running' BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
    service.api.run(id, "approval");
    const approval = await waitForPrompt();
    rejectAnswer();
    await assert.rejects(
      () => service.api.answer(id, approval.id, "invalid"),
      /選択肢/,
    );
    await assert.rejects(
      () => service.api.answer(id, approval.id, "decline"),
      /write failed/,
    );
    assert.equal(service.store.get(id).state, "waiting");
    assert.deepEqual(pending(), [approval]);
    const decisions = () =>
      service.store
        .events(id)
        .filter((event) => event.kind === "decision")
        .map((event) => event.text);
    assert.deepEqual(decisions(), []);
    db.exec("DROP TRIGGER fail_answer");
    await service.api.answer(id, approval.id, "decline");
    const first = await waitForPrompt();
    assert.equal(first.text, "A?");
    const approvalRecord = service.store
      .events(id)
      .find((event) => event.kind === "approval");
    assert(approvalRecord);
    assert.deepEqual(decisions(), [`#${approvalRecord.seq} decline`]);
    db.exec(`CREATE TEMP TRIGGER fail_prompt BEFORE INSERT ON events
      WHEN NEW.kind='input' BEGIN SELECT RAISE(ABORT, 'log failed'); END;`);
    await assert.rejects(
      () => service.api.answer(id, first.id, "bad"),
      /log failed/,
    );
    assert.deepEqual(pending(), [first]);
    db.exec("DROP TRIGGER fail_prompt");
    rejectAnswer();
    await service.api.answer(id, first.id, "one");
    const second = await waitForPrompt();
    assert.equal(second.text, "B?");
    await assert.rejects(
      () => service.api.answer(id, second.id, "bad"),
      /write failed/,
    );
    assert.deepEqual(pending(), [second]);
    assert.equal(service.store.get(id).state, "waiting");
    db.exec("DROP TRIGGER fail_answer");
    await service.api.answer(id, second.id, "two");
    await idle(service, id);
    assert.equal(service.store.get(id).state, "completed");
  },
);

test(
  "再起動後も承認の判断が変更後の承認要求に紐づく",
  opts,
  async (context) => {
    const { service, id, database } = await workspace(context);
    service.api.run(id, "patch updates");
    const deadline = Date.now() + 5000;
    while (!service.api.detail(id).asks[0]?.text.includes("+after prompt")) {
      assert(Date.now() < deadline, "missing revised approval");
      await sleep(10);
    }
    await service.api.answer(id, service.api.detail(id).asks[0].id, "accept");
    await idle(service, id);
    service.store.db.close();
    const reopened = new Store(database);
    try {
      const history = reopened.events(id);
      const approvals = history.filter((event) => event.kind === "approval");
      assert.equal(approvals.length, 2);
      assert.match(approvals[1].text, /\+after prompt/);
      assert.equal(
        history.find((event) => event.kind === "decision")?.text,
        `#${approvals[1].seq} accept`,
      );
    } finally {
      reopened.db.close();
    }
  },
);

for (const rejectState of [false, true]) {
  test(
    `チェックポイントの保存を再試行すると、後から編集しても元のツリーを記録する（状態の保存は${rejectState ? "拒否" : "許可"}）`,
    opts,
    async (context) => {
      const { service, id } = await workspace(context);
      const { db } = service.store;
      if (rejectState) db.exec(rejectTerminalWrites);
      db.exec(
        `CREATE TEMP TRIGGER reject_after BEFORE INSERT ON points WHEN NEW.label='After' BEGIN SELECT RAISE(ABORT,'no space for snapshot'); END;`,
      );
      service.api.run(id, "create");
      await idle(service, id);
      const capturedBy = Date.now();
      const { rev } = await service.api.inspect(id);
      writeFileSync(
        join(service.store.get(id).cwd, "later.ts"),
        "// user edit\n",
      );
      const laterRevision = (await service.api.inspect(id)).rev;
      const snapshotsBeforeRetry = service.store
        .points(id)
        .filter((point) => point.label === "Snapshot");
      assert.equal(service.api.detail(id).pendingOutcome, true);
      assert.throws(
        () => service.api.retryOutcome(id),
        /no space for snapshot/,
      );
      db.exec("DROP TRIGGER reject_after");
      if (rejectState) {
        assert.throws(
          () => service.api.retryOutcome(id),
          /terminal write blocked/,
        );
        db.exec("DROP TRIGGER reject_terminal");
      }
      service.api.retryOutcome(id);
      const after = service.store
        .points(id)
        .filter((point) => point.label === "After");
      assert.equal(after.length, 1);
      assert.equal(after[0].rev, rev);
      assert.ok(after[0].time <= capturedBy);
      assert.equal(service.store.get(id).state, "completed");
      assert.equal(service.api.detail(id).pendingOutcome, undefined);
      assert.notEqual((await service.api.inspect(id)).rev, rev);
      assert.equal(service.store.points(id)[0].rev, laterRevision);
      assert.deepEqual(
        service.store.points(id).filter((point) => point.label === "Snapshot"),
        snapshotsBeforeRetry,
      );
    },
  );
}

test(
  "チェックポイントの保存に失敗してもレビューの送信と終了時の別セッションの保存を妨げない",
  opts,
  async (context) => {
    const { service, id, database } = await workspace(context);
    const { db } = service.store;
    const second = await service.api.create(
      service.store.get(id).repo,
      "other",
    );
    db.exec(
      `CREATE TEMP TRIGGER block_first AFTER INSERT ON points WHEN NEW.label='After' AND NEW.sid='${id}' BEGIN SELECT RAISE(ABORT,'snapshot unavailable'); END;`,
    );
    await pendingReview(service, id);
    service.api.run(second.id, "create");
    await idle(service, second.id);
    await service.shutdown();
    db.exec("DROP TRIGGER reject_terminal");
    assert.throws(() => service.retryAfterShutdown(), /snapshot unavailable/);
    assert.equal(
      service.api.list().find((session) => session.id === id)?.state,
      "completed",
    );
    assert.equal(service.api.detail(second.id).pendingOutcome, undefined);
    service.store.db.close();
    const reopened = new Store(database);
    try {
      assert.equal(reopened.notes(id)[0].delivery, "sent");
      assert.equal(reopened.get(second.id).state, "completed");
    } finally {
      reopened.db.close();
    }
  },
);

test(
  "追記直後にプロバイダーが完了通知を送らず終了しても、再起動時や次のターンで追記を繰り返さない",
  opts,
  async (context) => {
    const { service, id, database } = await workspace(context);
    const { cwd, repo } = service.store.get(id);
    const file = "initial.ts";
    const before = "// initial\n";
    const after = before + "// appended\n";
    const checkFiles = () => {
      assert.equal(readFileSync(join(cwd, file), "utf8"), after);
      assert.equal(readFileSync(join(repo, file), "utf8"), before);
    };
    const prompt = "append then crash";
    service.api.run(id, prompt);
    await idle(service, id);
    assert.equal(service.store.get(id).state, "failed");
    const history = service.api.detail(id);
    assert.equal(history.events.at(-1)?.kind, "error");
    assert.match(history.events.at(-1)?.text ?? "", /\b37\b/);
    checkFiles();
    await service.shutdown();
    service.store.db.close();

    const reopened = new Service(database, () => {});
    try {
      assert.equal(reopened.api.list()[0].state, "failed");
      const detail = reopened.api.detail(id);
      assert.deepEqual(detail, history);
      const start = detail.points.find((point) => point.label === "Before");
      const end = detail.points.find((point) => point.label === "After");
      assert.ok(start && end);
      assert.equal((await reopened.api.inspect(id)).rev, end.rev);
      assert.deepEqual(
        await reopened.api.diff(id, start.rev, end.rev, file, file),
        { before, after },
      );
      assert.equal(reopened.tasks.size, 0);
      checkFiles();

      const next = "verify checkout";
      reopened.api.run(id, next);
      await idle(reopened, id);
      assert.equal(reopened.store.get(id).state, "completed");
      assert.deepEqual(
        reopened.api
          .detail(id)
          .events.filter((e) => e.kind === "user")
          .map((e) => e.text),
        [prompt, next],
      );
      checkFiles();
    } finally {
      await reopened.shutdown();
      reopened.store.db.close();
    }
  },
);
