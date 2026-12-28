import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { it, expect, vi } from "vitest";
import { ClaudeMessages } from "./messages.ts";
import { ClaudeRequests } from "./requests.ts";
const session_id = "12345678-1234-4234-8234-123456789abc";
function start() {
  const emit = vi.fn(),
    send = vi.fn();
  const requests = new ClaudeRequests(emit, send);
  const messages = new ClaudeMessages(session_id, emit, vi.fn(), requests);
  const receive = (m: object) => messages.receive(JSON.stringify(m));
  receive({ type: "system", subtype: "init", session_id });
  return { emit, send, requests, messages, receive };
}
it("Claude の部分応答と確定応答を二重に表示しない", () => {
  const { receive, emit } = start();
  receive({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "text_delta", text: "表示" },
    },
  });
  receive({
    type: "assistant",
    message: { content: [{ type: "text", text: "表示" }] },
  });
  receive({
    type: "result",
    session_id,
    subtype: "success",
    is_error: false,
    stop_reason: "end_turn",
    result: "表示",
  });
  expect(emit).toHaveBeenCalledExactlyOnceWith({ kind: "delta", text: "表示" });
});
it.each([
  { is_error: true },
  { session_id: "12345678-1234-4234-8234-123456789abd" },
  { stop_reason: "tool_deferred" },
  { subtype: "error_during_execution" },
])("別の会話やエラー、未完了の結果を成功扱いしない %o", (change) => {
  const { receive, messages } = start();
  expect(() =>
    receive({
      type: "result",
      session_id,
      subtype: "success",
      is_error: false,
      stop_reason: "end_turn",
      ...change,
    }),
  ).toThrow(errorWithMessage(/会話が一致|完了を確認/));
  expect(messages.completed).toBe(false);
});
it("質問が複数ある場合は全回答を同じ要求に返す", () => {
  const { receive, emit, requests, send } = start();
  const questions = ["どこ", "いつ"].map((question) => ({
    question,
    multiSelect: false,
    options: [{ label: "未定", description: "後で決める" }],
  }));
  receive({
    type: "control_request",
    request_id: "a",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      tool_use_id: "q",
      input: { questions },
    },
  });
  expect(emit.mock.calls[0][0].text).toBe("どこ\n未定 — 後で決める");
  expect(emit.mock.calls[0][0].options).toBeUndefined();
  requests.answer(emit.mock.calls[0][0].id, "ここ", vi.fn());
  expect(send).not.toHaveBeenCalled();
  requests.answer(emit.mock.calls[1][0].id, "いま", vi.fn());
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "control_response",
    response: {
      request_id: "a",
      subtype: "success",
      response: {
        behavior: "allow",
        updatedInput: { questions, answers: { どこ: "ここ", いつ: "いま" } },
      },
    },
  });
});

it("結果に本文があり回答が先に届かなかった場合は結果の本文を表示する", () => {
  const { receive, emit, messages } = start();
  receive({
    type: "result",
    session_id,
    subtype: "success",
    is_error: false,
    stop_reason: "end_turn",
    result: "完了しました",
  });
  expect(emit).toHaveBeenCalledExactlyOnceWith({
    kind: "delta",
    text: "完了しました",
  });
  expect(messages.completed).toBe(true);
  expect(() =>
    receive({ type: "system", subtype: "init", session_id }),
  ).toThrow(errorWithMessage(/終了後/));
  expect(emit).toHaveBeenCalledTimes(1);
});

it("通常の通知を無視し、ツール操作が失敗したときだけ履歴に残す", () => {
  const { receive, emit } = start();
  receive({ type: "system", subtype: "status" });
  receive({
    type: "stream_event",
    event: { type: "message_start" },
  });
  receive({
    type: "user",
    message: { content: [{ type: "tool_result", is_error: false }] },
  });
  expect(emit).not.toHaveBeenCalled();
  receive({
    type: "user",
    message: {
      content: [{ type: "text" }, { type: "tool_result", is_error: true }],
    },
  });
  expect(emit).toHaveBeenCalledExactlyOnceWith({
    kind: "error",
    text: "Claude Code のツール操作が拒否されたか失敗しました。",
  });
});

it.each([{}, { session_id }])(
  "初期化通知に会話がない場合や初期化が重複した場合は拒否する %o",
  (fields) => {
    const emit = vi.fn();
    const persist = vi.fn();
    const requests = new ClaudeRequests(emit, vi.fn());
    const messages = new ClaudeMessages(session_id, emit, persist, requests);
    if (fields.session_id)
      messages.receive(
        JSON.stringify({ type: "system", subtype: "init", ...fields }),
      );
    expect(() =>
      messages.receive(
        JSON.stringify({ type: "system", subtype: "init", ...fields }),
      ),
    ).toThrow(errorWithMessage(/初期化に失敗/));
    expect(persist).toHaveBeenCalledTimes(fields.session_id ? 1 : 0);
    expect(emit).not.toHaveBeenCalled();
  },
);

it("初期化前の応答と要求 ID のない承認依頼を受理しない", () => {
  const emit = vi.fn();
  const persist = vi.fn();
  const send = vi.fn();
  const requests = new ClaudeRequests(emit, send);
  const messages = new ClaudeMessages(session_id, emit, persist, requests);
  expect(() => messages.receive(JSON.stringify({ type: "assistant" }))).toThrow(
    errorWithMessage(/会話を開始できません/),
  );
  messages.receive(
    JSON.stringify({ type: "system", subtype: "init", session_id }),
  );
  expect(() =>
    messages.receive(JSON.stringify({ type: "control_request" })),
  ).toThrow(errorWithMessage(/要求 ID/));
  expect(emit).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("撤回した質問には回答を送れず、正常な結果だけでターンを閉じる", () => {
  const { receive, emit, send, requests, messages } = start();
  receive({
    type: "control_request",
    request_id: "pending",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      input: {
        questions: [{ question: "どこ？", options: [{ label: "ここ" }] }],
      },
      tool_use_id: "tool",
    },
  });
  const finish = () =>
    receive({
      type: "result",
      session_id,
      subtype: "success",
      is_error: false,
      stop_reason: "end_turn",
    });
  expect(finish).toThrow(errorWithMessage(/完了を確認/));
  expect(messages.completed).toBe(false);
  const [{ id }] = emit.mock.calls[0];
  receive({ type: "control_cancel_request", request_id: "other" });
  expect(emit).toHaveBeenCalledTimes(1);
  receive({ type: "control_cancel_request", request_id: "pending" });
  expect(emit).toHaveBeenLastCalledWith({ kind: "resolved", id, text: "" });
  const persist = vi.fn();
  expect(() => requests.answer(id, "選択", persist)).toThrow(
    errorWithMessage(/期限/),
  );
  expect(persist).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  finish();
  expect(messages.completed).toBe(true);
});

it("空白だけの回答を拒否し、空白を含む回答は入力どおり送る", () => {
  const { receive, emit, send, requests } = start();
  const input = {
    questions: [{ question: "選択", options: [{ label: "候補" }] }],
  };
  receive({
    type: "control_request",
    request_id: "question",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      input,
      tool_use_id: "tool",
    },
  });
  const [{ id, text }] = emit.mock.calls[0];
  expect(text).toBe("選択\n候補");
  const persist = vi.fn();
  expect(() => requests.answer(id, " \t\n", persist)).toThrow(
    errorWithMessage(/回答を入力/),
  );
  expect(persist).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  requests.answer(id, "  自由記入  ", persist);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "question",
      response: {
        behavior: "allow",
        updatedInput: { ...input, answers: { 選択: "  自由記入  " } },
      },
    },
  });
});

it.each([
  ["EnterPlanMode", {}],
  ["ExitPlanMode", {}],
  ["Write", { content: "あ".repeat(65_537) }],
  [
    "AskUserQuestion",
    {
      questions: [
        { question: "重複", options: [] },
        { question: "重複", options: [] },
      ],
    },
  ],
])(
  "内容が大きすぎる操作、モード変更、回答先が重複する質問は拒否する %s",
  (tool, input) => {
    const { receive, emit, send, requests } = start();
    receive({
      type: "control_request",
      request_id: "test",
      request: {
        subtype: "can_use_tool",
        tool_use_id: "tool",
        tool_name: tool,
        input,
      },
    });
    expect(requests.waiting).toBe(false);
    expect(
      emit.mock.calls.some(
        ([event]) => event.kind === "approval" || event.kind === "input",
      ),
    ).toBe(false);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "test",
        response: { behavior: "deny", message: "Permission denied by Grove" },
      },
    });
  },
);

it("未対応の要求と無効な承認操作で返信せず、表示した許可の判断だけを返す", () => {
  const { receive, emit, send, requests } = start();
  expect(() =>
    receive({
      type: "control_request",
      request_id: "other",
      request: { subtype: "unsupported" },
    }),
  ).toThrow(errorWithMessage(/未対応/));
  expect(emit).not.toHaveBeenCalled();
  receive({
    type: "control_request",
    request_id: "read",
    request: {
      subtype: "can_use_tool",
      tool_use_id: "tool",
      tool_name: "Read",
      input: { file_path: "sample.txt" },
    },
  });
  const [{ id, options }] = emit.mock.calls[0];
  expect(options).toEqual(["accept", "decline"]);
  const persist = vi.fn();
  expect(() => requests.answer(id, "acceptForSession", persist)).toThrow(
    errorWithMessage(/無効な承認/),
  );
  expect(persist).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  requests.answer(id, "decline", persist);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "read",
      response: { behavior: "deny", message: "Permission denied by Grove" },
    },
  });
});
