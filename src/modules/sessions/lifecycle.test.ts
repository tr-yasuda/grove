import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { afterEach, expect, it, vi } from "vitest";
import { logger, logSessionFailure } from "../../platform/logger.ts";
import { Store } from "../../store.ts";
import { advance, phases, type SessionEvent } from "./lifecycle.ts";

const sessionId = "local-session";
const session = {
  id: sessionId,
  cwd: "/tree",
  repo: "/repo",
  name: "Review",
  base: "base",
  archived: 0,
};
afterEach(() => {
  vi.restoreAllMocks();
});

it("古い回答や重複した開始要求が届いても最後の回答まで入力待ちを維持する", () => {
  const sequence = [
    ["start", "running"],
    ["ask", "waiting"],
    ["invalidReply", "waiting"],
    ["start", "waiting"],
    ["ask", "waiting"],
    ["answer", "running"],
    ["complete", "completed"],
    ["restart", "completed"],
  ] as const;
  const store = new Store(":memory:");
  try {
    store.add({ ...session, state: "ready" });
    for (const [event, expected] of sequence) {
      expect(store.transition(sessionId, event)).toBe(expected);
      expect(store.get(sessionId).state).toBe(expected);
    }
  } finally {
    store.db.close();
  }
});

it.each(phases)(
  "%sから何度再起動しても復旧結果は変わらず、遅れて届いたプロバイダーの通知も無視する",
  (phase) => {
    const recovered = advance(phase, "restart");
    expect(recovered).toBe(
      phase === "running" || phase === "waiting" ? "interrupted" : phase,
    );
    const lateEvents: SessionEvent[] = [
      "restart",
      "ask",
      "answer",
      "invalidReply",
      "fail",
      "complete",
      "cancel",
    ];
    for (const event of lateEvents)
      expect(advance(recovered, event)).toBe(recovered);
    expect(advance(recovered, "start")).toBe("running");
  },
);

it.each(["failed", "interrupted"] as const)(
  "%sへの重複した終了処理を拒否し、エラーを二重に記録しない",
  (terminal) => {
    const store = new Store(":memory:");
    try {
      store.add({ ...session, state: "waiting" });
      store.finish(sessionId, terminal, [], "original error");
      expect(() =>
        store.finish(sessionId, terminal, [], "duplicate error"),
      ).toThrow(errorWithMessage("セッションは実行中ではありません。"));
      expect(store.get(sessionId).state).toBe(terminal);
      expect(store.events(sessionId)).toMatchObject([
        { kind: "error", text: "original error" },
      ]);
    } finally {
      store.db.close();
    }
  },
);

it("診断ログに依頼文、プロセス出力、例外の内部原因、例外として投げた任意の値を残さない", () => {
  const diagnostic = vi.spyOn(logger, "error").mockImplementation(() => {});
  const error = new TypeError("private prompt", {
    cause: new Error("private subprocess output"),
  });
  error.name = "private provider name";
  logSessionFailure(sessionId, error);
  logSessionFailure(sessionId, {
    stderr: "private diagnostic",
    toString() {
      throw new Error("do not stringify provider data");
    },
  });
  expect(diagnostic.mock.calls).toStrictEqual([
    ["Failed to persist session", { sessionId, category: "TypeError" }],
    ["Failed to persist session", { sessionId, category: "Unknown" }],
  ]);
});

it("レビューの一部だけが確定した場合は元に戻し、成功時に一度だけ確定する", () => {
  const store = new Store(":memory:");
  try {
    store.add({ ...session, state: "running" });
    store.note(sessionId, {
      path: "index.ts",
      oldPath: "index.ts",
      base: "base",
      target: "snapshot",
      side: "new",
      start: 1,
      end: 1,
      code: "export {}",
      text: "Add exports",
    });
    const notes = store.notes(sessionId);
    const noteId = notes[0].id;
    store.beginReview(sessionId, notes, [], "snapshot", "Review");
    expect(() =>
      store.finish(sessionId, "completed", [noteId, "missing-note"]),
    ).toThrow(errorWithMessage("レビュー送信の確定に失敗しました。"));
    expect(store.get(sessionId).state).toBe("running");
    expect(store.notes(sessionId)).toMatchObject([
      { id: noteId, delivery: "sending", sent: 0 },
    ]);
    store.finish(sessionId, "completed", [noteId]);
    expect(store.get(sessionId).state).toBe("completed");
    const confirmed = store.notes(sessionId);
    expect(confirmed[0].delivery).toBe("sent");
    expect(() => store.finish(sessionId, "completed", [])).toThrow(
      errorWithMessage("セッションは実行中ではありません。"),
    );
    expect(store.notes(sessionId)).toEqual(confirmed);
  } finally {
    store.db.close();
  }
});

it("アーカイブ状態と再開用スレッドを一緒に保存する", () => {
  const store = new Store(":memory:");
  try {
    const archived = {
      ...session,
      state: "completed" as const,
      archived: 1,
      thread: "past",
      provider: "codex" as const,
    };
    store.add(archived);
    expect(store.get(sessionId)).toEqual(archived);
  } finally {
    store.db.close();
  }
});
