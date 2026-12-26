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
  ).toThrow(/会話が一致|完了を確認/);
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
