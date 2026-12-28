import { test, afterAll, vi, expect } from "vitest";
import assert from "node:assert/strict";
import {
  accessSync,
  constants,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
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
function fixtureCodex(
  emit: (event: AgentEvent) => void,
  saveThread: (id: string) => void,
) {
  return new Codex(cwd, emit, saveThread, async () => {});
}

test(
  "CLI が見つからない場合は起動環境の確認を案内し、PATH を直して依頼できる",
  opts,
  async () => {
    const originalPath = process.env.PATH;
    try {
      process.env.PATH = cwd;
      await assert.rejects(
        fixtureCodex(noop, noop).run("unused"),
        /codex --version.*PATH.*起動し直して/,
      );
    } finally {
      process.env.PATH = originalPath;
    }
    const events: AgentEvent[] = [];
    await fixtureCodex((event) => events.push(event), noop).run(
      "already completed",
    );
    assert(
      events.some((event) => event.kind === "delta" && event.text === "届いた"),
    );
  },
);

test(
  "初期化直後に CLI の入力が閉じても未送信と分かる",
  opts,
  async (context) => {
    const bin = mkdtempSync(join(tmpdir(), "grove-closed-input-"));
    const originalPath = process.env.PATH;
    context.onTestFinished(() => {
      process.env.PATH = originalPath;
      rmSync(bin, { recursive: true, force: true });
    });
    writeFileSync(
      join(bin, "codex"),
      `#!/bin/sh
read -r initialize
exec 0<&-
echo '{"id":1,"result":{}}'
exit 1
`,
      { mode: 0o700 },
    );
    process.env.PATH = bin;
    await assert.rejects(
      fixtureCodex(noop, noop).run("unused"),
      /今回の依頼は送信されていません/,
    );
  },
);

test(
  "開始時のストリーム出力を重複なく受け取り、保存したスレッドIDで再開する",
  opts,
  async () => {
    let thread: string | undefined;
    const events: AgentEvent[] = [];
    const start = fixtureCodex(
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
    await fixtureCodex(noop, noop).run("fix", thread);
    assert.match(readFileSync(join(cwd, "hello.ts"), "utf8"), /Hello, world!/);
  },
);

test(
  "承認を断ると回答を変更できず、許可されていない選択肢は拒否し、複数の質問に回答を対応付ける",
  opts,
  async () => {
    const inputs = ["one", "two"];
    const agent = fixtureCodex((e) => {
      if (!e.id) return;
      const id = e.id;
      if (e.kind === "approval") {
        assert.deepEqual(e.options, ["decline", "accept"]);
        assert.throws(() => agent.answer(id, "acceptForSession"));
        agent.answer(id, "decline");
        assert.throws(() => agent.answer(id, "accept"));
      }
      if (e.kind === "input") agent.answer(id, inputs.shift() ?? "");
    }, noop);
    await agent.run("approval");
    assert.equal(inputs.length, 0);
  },
);

test(
  "開始を確認したターンだけが入力要求・完了通知・パッチ情報を送れる",
  opts,
  async () => {
    const approvals: string[] = [];
    const agent = fixtureCodex((event) => {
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
    }, noop);
    await agent.run("isolation");
    assert.equal(approvals.length, 2);
  },
);

test(
  "開始応答で完了が確定した場合、先に届いた同じターンのイベントだけを処理し、成功を一度だけ通知する",
  opts,
  async () => {
    const log: string[] = [];
    const agent = fixtureCodex(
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
  "起動失敗や初期化の手順違反では依頼を送らず、原因を区別する",
  opts,
  async () => {
    for (const [mode, expected] of [
      [
        "startup exit",
        /終了しました（1）。.*依頼は送信されていません。.*書き込み権限/,
      ],
      ["early thread", /初期化前/],
      ["duplicate initialize", /初期化応答が重複/],
    ] as const) {
      process.env.GROVE_FIXTURE_HANDSHAKE = mode;
      try {
        let prepared = false;
        await assert.rejects(
          fixtureCodex(noop, noop).run("unused", undefined, {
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
    fixtureCodex(noop, noop).run("duplicate turn response"),
    /ターン応答が重複/,
  );
});

test("未知のメソッドに暗黙の許可を与えない", opts, async () => {
  const events: AgentEvent[] = [];
  await fixtureCodex((e) => events.push(e), noop).run("unsupported");
  assert(events.some((e) => e.kind === "warning"));
});

test("中断要求が実行中のターンに届く", opts, async () => {
  const agent = fixtureCodex((e) => {
    if (e.kind === "delta") agent.interrupt();
  }, noop);
  await assert.rejects(agent.run("interrupt"), { name: "AbortError" });
});

test("ターンの失敗、通信障害、RPCエラーを区別する", opts, async () => {
  await assert.rejects(
    fixtureCodex(noop, noop).run("fail"),
    /実行に失敗しました（failed）/,
  );
  await assert.rejects(
    fixtureCodex(noop, noop).run("disconnect"),
    /予期せず終了しました（7）。$/,
  );
  await assert.rejects(fixtureCodex(noop, noop).run("error"), /Bad turn/);
});

test("認証エラーの再試行で成功した場合はログインを促さない", opts, async () => {
  const events: AgentEvent[] = [];
  await fixtureCodex((event) => events.push(event), noop).run(
    "retry succeeded",
  );
  assert(
    events.some(
      (event) => event.kind === "warning" && event.text.includes("再試行"),
    ),
  );
  assert(
    events.every(
      (event) =>
        !/codex login|Upstream authentication details/.test(event.text),
    ),
  );
});

test.for(["authentication rejected", "HTTP 401"])(
  "接続先が認証を拒否した場合は設定を確認する方法を案内する（%s）",
  opts,
  async (prompt) => {
    const events: AgentEvent[] = [];
    const agent = fixtureCodex((event) => events.push(event), noop);
    await assert.rejects(
      agent.run(prompt),
      /認証.*codex login status.*認証方法/s,
    );
    assert(
      events.some(
        (event) => event.kind === "warning" && /認証/.test(event.text),
      ),
    );
    assert(
      events.every(
        (event) => !event.text.includes("Upstream authentication details"),
      ),
    );
  },
);

test(
  "パッチの内容、一時的な権限、承認要求の取り下げを反映する",
  opts,
  async () => {
    let count = 0;
    let stale = "";
    const agent = fixtureCodex((e) => {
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
    }, noop);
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
    const agent = fixtureCodex((event) => {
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
        assert.equal(event.fileApproval?.changes[0]?.diff, "+before prompt");
        assert.doesNotMatch(event.text, /initial/);
      } else {
        assert(revoked);
        assert.notEqual(event.id, seen[0]);
        assert.match(event.text, /after prompt/);
        assert.equal(event.fileApproval?.changes[0]?.diff, "+after prompt");
        assert.throws(() => agent.answer(seen[0], "accept"));
        agent.answer(event.id, "accept");
      }
    }, noop);
    await agent.run("patch updates");
    assert.equal(seen.length, 2);
  },
);

test(
  "保留中のRPC IDが再利用されたら、競合するコマンドを提示せず処理を拒否する",
  opts,
  async () => {
    const approvals: AgentEvent[] = [];
    const agent = fixtureCodex((event) => {
      if (event.kind === "approval") approvals.push(event);
    }, noop);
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
    const seen: string[] = [];
    const agent = fixtureCodex((event) => {
      if (event.kind === "input") {
        assert.equal(event.text, "どの版？");
        assert.ok(event.id);
        agent.answer(event.id, "安定版");
      } else if (event.kind === "delta") {
        seen.push(event.text);
      }
    }, noop);
    await agent.run("pipe-success", undefined, {
      prepare: async (dispatch) => dispatch(),
      success: () => {
        assert.deepEqual(seen, ["回答を受信"]);
        acknowledgeCompletion();
      },
    });
    expect(acknowledgeCompletion).toHaveBeenCalledOnce();
    assert.equal(
      readFileSync(join(cwd, "pipe-eof.txt"), "utf8"),
      "stdin closed",
    );
  },
);
test(
  "子孫プロセスがパイプを継承していても予期しない終了を報告する",
  opts,
  async () => {
    const events: AgentEvent[] = [];
    const success = vi.fn();
    await assert.rejects(
      fixtureCodex((event) => events.push(event), noop).run(
        "pipe-crash",
        undefined,
        { prepare: async (dispatch) => dispatch(), success },
      ),
      /予期せず終了しました（23）/,
    );
    assert.deepEqual(events, [{ kind: "delta", text: "切断前に受信" }]);
    expect(success).not.toHaveBeenCalled();
  },
);

test(
  "不正なUTF-8を含む出力を黙って書き換えず、完了としても扱わない",
  opts,
  async () => {
    const events: AgentEvent[] = [];
    await assert.rejects(
      fixtureCodex((event) => events.push(event), noop).run("invalid utf8"),
      /UTF-8/,
    );
    assert.deepEqual(events, []);
  },
);
test(
  "終端のないフレームが上限を超えたらサーバーの切断を待たずに失敗する",
  opts,
  async () => {
    const agent = fixtureCodex(noop, noop);
    try {
      await assert.rejects(agent.run("excessive frame"), /上限/);
    } finally {
      agent.close();
    }
  },
);
test.each([
  ["final without newline", "eof-success.txt", true],
  ["failure without newline", "eof-failure.txt", false],
] as const)(
  "最後の結果に改行がなくても、標準出力の終端で結果を確定して子プロセスの標準入力を閉じる %s",
  opts,
  async (prompt, eofMarker, succeeded) => {
    const events: AgentEvent[] = [];
    const acknowledgeCompletion = vi.fn<() => void>();
    const turn = fixtureCodex((event) => events.push(event), noop).run(
      prompt,
      undefined,
      {
        prepare: async (dispatch) => dispatch(),
        success: acknowledgeCompletion,
      },
    );
    if (succeeded) await turn;
    else await assert.rejects(turn, /最後の結果は失敗/);
    assert.deepEqual(events, [{ kind: "delta", text: "最後まで受信" }]);
    expect(acknowledgeCompletion).toHaveBeenCalledTimes(succeeded ? 1 : 0);
    assert.equal(readFileSync(join(cwd, eofMarker), "utf8"), "stdin closed");
  },
);

test(
  "CLI が別の作業ディレクトリを返したときは依頼を送らず会話も登録しない",
  opts,
  async () => {
    const original = process.env.GROVE_FIXTURE_HANDSHAKE;
    vi.stubEnv("GROVE_FIXTURE_HANDSHAKE", "different checkout");
    try {
      const emit = vi.fn();
      const saveThread = vi.fn();
      const prepare = vi.fn(async () => {});
      const success = vi.fn();
      await assert.rejects(
        fixtureCodex(emit, saveThread).run("unused", undefined, {
          prepare,
          success,
        }),
        /作業ディレクトリが一致しません/,
      );
      expect(prepare).not.toHaveBeenCalled();
      expect(success).not.toHaveBeenCalled();
      expect(saveThread).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    } finally {
      vi.stubEnv("GROVE_FIXTURE_HANDSHAKE", original);
    }
  },
);

test(
  "ターン ID がなければ会話を登録せず依頼の成功も通知しない",
  opts,
  async () => {
    const emit = vi.fn();
    const saveThread = vi.fn();
    const success = vi.fn();
    await assert.rejects(
      fixtureCodex(emit, saveThread).run("missing turn id", undefined, {
        prepare: async (dispatch) => dispatch(),
        success,
      }),
      /ターン ID が返されませんでした/,
    );
    expect(saveThread).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  },
);

test(
  "成功結果と同じデータに末尾の承認や本文が届いても確定済みのターンを再開しない",
  opts,
  async ({ onTestFinished }) => {
    const events: AgentEvent[] = [];
    const success = vi.fn();
    const agent = fixtureCodex((event) => events.push(event), noop);
    onTestFinished(() => agent.close());
    await agent.run("late frames after result", undefined, {
      prepare: async (dispatch) => dispatch(),
      success,
    });
    expect(events).toEqual([{ kind: "delta", text: "表示する本文" }]);
    expect(success).toHaveBeenCalledTimes(1);
  },
);
