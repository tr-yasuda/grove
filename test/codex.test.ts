import { test, afterAll, vi, expect } from "vitest";
import assert from "node:assert/strict";
import {
  accessSync,
  constants,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Codex, type AgentEvent } from "../src/codex.ts";

const cwd = mkdtempSync(join(tmpdir(), "grove-codex-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
if (process.platform !== "win32")
  accessSync(join(import.meta.dirname, "fixtures", "codex"), constants.X_OK);
process.env.PATH =
  join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH;
process.env.GROVE_FAKE = "1";
const opts = { timeout: 6000, skip: process.platform === "win32" };
function noop() {}

test(
  "開始時のストリーム出力を重複なく受け取り、保存したスレッドIDで再開する",
  opts,
  async () => {
    let thread: string | undefined;
    const events: AgentEvent[] = [];
    const start = new Codex(
      cwd,
      (e) => events.push(e),
      (id) => {
        thread = id;
      },
    );
    await start.run("create file");
    assert.equal(thread, "fixture-thread");
    assert.equal(
      events
        .filter((e) => e.kind === "delta")
        .map((e) => e.text)
        .join("")
        .trim(),
      "Working…\n\nCreated hello.ts",
    );
    assert(
      events.some((e) => e.kind === "file" && e.text.includes("hello.ts")),
    );
    assert.match(readFileSync(join(cwd, "hello.ts"), "utf8"), /Hi/);
    await new Codex(cwd, noop, noop).run("fix", thread);
    assert.match(readFileSync(join(cwd, "hello.ts"), "utf8"), /Hello, world!/);
  },
);

test(
  "承認を断ると回答を変更できず、許可されていない選択肢は拒否し、複数の質問に回答を対応付ける",
  opts,
  async () => {
    const inputs = ["one", "two"];
    const agent = new Codex(
      cwd,
      (e) => {
        if (!e.id) return;
        const id = e.id;
        if (e.kind === "approval") {
          assert.deepEqual(e.options, ["decline", "accept"]);
          assert.throws(() => agent.answer(id, "acceptForSession"));
          agent.answer(id, "decline");
          assert.throws(() => agent.answer(id, "accept"));
        }
        if (e.kind === "input") agent.answer(id, inputs.shift() ?? "");
      },
      noop,
    );
    await agent.run("approval");
    assert.equal(inputs.length, 0);
  },
);

test(
  "開始を確認したターンだけが入力要求・完了通知・パッチ情報を送れる",
  opts,
  async () => {
    const approvals: string[] = [];
    const agent = new Codex(
      cwd,
      (event) => {
        assert.notEqual(event.kind, "input");
        if (event.kind !== "approval") return;
        assert(event.id);
        approvals.push(event.text);
        if (approvals.length === 1) assert.match(event.text, /early valid/);
        else {
          assert.doesNotMatch(event.text, /foreign/);
          assert(!event.options?.includes("accept"));
        }
        agent.answer(event.id, "decline");
      },
      noop,
    );
    await agent.run("isolation");
    assert.equal(approvals.length, 2);
  },
);

test(
  "開始応答で完了が確定した場合、先に届いた同じターンのイベントだけを処理し、成功を一度だけ通知する",
  opts,
  async () => {
    const log: string[] = [];
    const agent = new Codex(
      cwd,
      (event) => log.push(`${event.kind}:${event.text}`),
      noop,
    );
    await agent.run("already completed", undefined, {
      prepare: async (dispatch) => dispatch(),
      success: () => log.push("committed"),
    });
    assert.deepEqual(log, ["delta:届いた", "delta:\n\n", "committed"]);
  },
);

test(
  "初期化時の応答で手順を飛ばしたり同じ手順を繰り返したりできない",
  opts,
  async () => {
    for (const [mode, expected] of [
      ["early thread", /初期化前/],
      ["duplicate initialize", /初期化応答が重複/],
    ] as const) {
      process.env.GROVE_FIXTURE_HANDSHAKE = mode;
      try {
        let prepared = false;
        await assert.rejects(
          new Codex(cwd, noop, noop).run("unused", undefined, {
            prepare: async (dispatch) => {
              prepared = true;
              dispatch();
            },
            success: noop,
          }),
          expected,
        );
        assert.equal(prepared, false);
      } finally {
        delete process.env.GROVE_FIXTURE_HANDSHAKE;
      }
    }
  },
);

test("重複したturn/start応答を完了通知として扱わない", opts, async () => {
  await assert.rejects(
    new Codex(cwd, noop, noop).run("duplicate turn response"),
    /ターン応答が重複/,
  );
});

test("未知のメソッドに暗黙の許可を与えない", opts, async () => {
  const events: AgentEvent[] = [];
  await new Codex(cwd, (e) => events.push(e), noop).run("unsupported");
  assert(events.some((e) => e.kind === "warning"));
});

test("中断要求が実行中のターンに届く", opts, async () => {
  const agent = new Codex(
    cwd,
    (e) => {
      if (e.kind === "delta") agent.interrupt();
    },
    noop,
  );
  await assert.rejects(agent.run("interrupt"), { name: "AbortError" });
});

test("ターンの失敗、通信障害、RPCエラーを区別する", opts, async () => {
  await assert.rejects(
    new Codex(cwd, noop, noop).run("fail"),
    /実行に失敗しました（failed）/,
  );
  await assert.rejects(
    new Codex(cwd, noop, noop).run("disconnect"),
    /予期せず終了しました（7）/,
  );
  await assert.rejects(new Codex(cwd, noop, noop).run("error"), /Bad turn/);
});

test(
  "パッチの内容、一時的な権限、承認要求の取り下げを反映する",
  opts,
  async () => {
    let count = 0;
    let stale = "";
    const agent = new Codex(
      cwd,
      (e) => {
        if (e.kind === "approval" && e.id) {
          if (++count === 1) assert.match(e.text, /new line/);
          if (count <= 2) agent.answer(e.id, "accept");
          else stale = e.id;
        }
        if (e.kind === "resolved") {
          assert.equal(e.id, stale);
          assert.throws(() => agent.answer(stale, "accept"));
          count++;
        }
      },
      noop,
    );
    await agent.run("permission");
    assert.equal(count, 4);
  },
);

test(
  "ファイル変更の承認対象は最新のパッチに限り、古い承認要求を無効にする",
  opts,
  async () => {
    const seen: string[] = [];
    let revoked = false;
    const agent = new Codex(
      cwd,
      (event) => {
        if (event.kind === "resolved") {
          assert.equal(event.id, seen[0]);
          assert.throws(() => agent.answer(seen[0], "accept"));
          revoked = true;
        }
        if (event.kind !== "approval") return;
        assert(event.id);
        seen.push(event.id);
        if (seen.length === 1) {
          assert.match(event.text, /before prompt/);
          assert.doesNotMatch(event.text, /initial/);
        } else {
          assert(revoked);
          assert.notEqual(event.id, seen[0]);
          assert.match(event.text, /after prompt/);
          assert.throws(() => agent.answer(seen[0], "accept"));
          agent.answer(event.id, "accept");
        }
      },
      noop,
    );
    await agent.run("patch updates");
    assert.equal(seen.length, 2);
  },
);

test(
  "保留中のRPC IDが再利用されたら、競合するコマンドを提示せず処理を拒否する",
  opts,
  async () => {
    const approvals: AgentEvent[] = [];
    const agent = new Codex(
      cwd,
      (event) => {
        if (event.kind === "approval") approvals.push(event);
      },
      noop,
    );
    await assert.rejects(agent.run("duplicate requests"), /重複/);
    assert.equal(approvals.length, 1);
    const promptId = approvals[0].id;
    assert(promptId);
    assert.throws(() => agent.answer(promptId, "accept"));
  },
);

test(
  "子孫プロセスが標準入出力を保持しても、完了したターンの終了処理が止まらない",
  opts,
  async () => {
    const acknowledgeCompletion = vi.fn<() => void>();
    await new Codex(cwd, noop, noop).run("pipe-success", undefined, {
      prepare: async (dispatch) => dispatch(),
      success: acknowledgeCompletion,
    });
    expect(acknowledgeCompletion).toHaveBeenCalledOnce();
  },
);
test(
  "子孫プロセスがパイプを継承していても予期しない終了を報告する",
  opts,
  async () => {
    await assert.rejects(new Codex(cwd, noop, noop).run("pipe-crash"), /23/);
  },
);

test(
  "不正なUTF-8を含む出力を黙って書き換えず、完了としても扱わない",
  opts,
  async () => {
    const events: AgentEvent[] = [];
    await assert.rejects(
      new Codex(cwd, (event) => events.push(event), noop).run("invalid utf8"),
      /UTF-8/,
    );
    assert.deepEqual(events, []);
  },
);
test(
  "終端のないフレームが上限を超えたらサーバーの切断を待たずに失敗する",
  opts,
  async () => {
    const agent = new Codex(cwd, noop, noop);
    try {
      await assert.rejects(agent.run("excessive frame"), /上限/);
    } finally {
      agent.close();
    }
  },
);
test(
  "最後の完了フレームに改行がなくても、入力の終端で完了を認識する",
  opts,
  async () => {
    const acknowledgeCompletion = vi.fn<() => void>();
    await new Codex(cwd, noop, noop).run("final without newline", undefined, {
      prepare: async (dispatch) => dispatch(),
      success: acknowledgeCompletion,
    });
    expect(acknowledgeCompletion).toHaveBeenCalledOnce();
  },
);
