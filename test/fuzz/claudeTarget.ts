import assert from "node:assert/strict";
import { ZodError } from "zod";
import { ClaudeMessages } from "../../src/modules/claude/messages.ts";
import { ClaudeRequests } from "../../src/modules/claude/requests.ts";
import type { AgentEvent } from "../../src/modules/execution/agent.ts";
import { exerciseFraming } from "./framing.ts";

export const sessionId = "12345678-1234-4234-8234-123456789abc";

const protocolErrors = new Set([
  "終了後の応答です。",
  "会話が一致しません。",
  "初期化に失敗しました。",
  "会話を開始できません。",
  "要求 ID がありません。",
  "完了を確認できません。",
  "Claude Code の未対応の入力要求です。",
]);

export function exerciseClaude(bytes: Buffer) {
  const { lines, frameError } = exerciseFraming(bytes);
  const events: Omit<AgentEvent, "id">[] = [];
  const replies: object[] = [];
  const prompts = new Set<string>();
  const pending = new Set<string>();
  const emit = ({ id, ...event }: AgentEvent) => {
    if (event.kind === "approval" || event.kind === "input") {
      assert.ok(id && !prompts.has(id), "prompt needs a fresh ID");
      prompts.add(id);
      pending.add(id);
    }
    if (event.kind === "resolved")
      assert.ok(id && pending.delete(id), "only live prompts can be resolved");
    events.push(event);
  };
  const requests = new ClaudeRequests(emit, (reply) => {
    assert.ok("response" in reply);
    const { response } = reply;
    assert.ok(response && typeof response === "object");
    assert.ok("request_id" in response && "response" in response);
    assert.equal(response.request_id, requestId);
    const decision = response.response;
    assert.ok(
      decision && typeof decision === "object" && "behavior" in decision,
    );
    assert.equal(decision.behavior, "deny", "no user approved an action");
    replies.push(reply);
  });
  let requestId: unknown;
  let savedThread: string | undefined;
  const messages = new ClaudeMessages(
    sessionId,
    emit,
    (thread) => {
      assert.equal(thread, sessionId);
      assert.equal(savedThread, undefined, "initialization must happen once");
      savedThread = thread;
    },
    requests,
  );

  let accepted = 0;
  let rejection: string | undefined;
  for (const line of lines) {
    try {
      const wire: unknown = JSON.parse(line);
      requestId =
        wire !== null && typeof wire === "object" && "request_id" in wire
          ? wire.request_id
          : undefined;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      requestId = undefined;
    }
    try {
      messages.receive(line);
      accepted++;
    } catch (error) {
      if (error instanceof SyntaxError) rejection = "JSON";
      else if (error instanceof ZodError) rejection = "schema";
      else if (error instanceof Error && protocolErrors.has(error.message))
        rejection = error.message;
      else throw error;
      break;
    }
  }
  if (messages.completed) {
    assert.equal(savedThread, sessionId);
    assert.equal(requests.waiting, false);
  }
  assert.equal(requests.waiting, pending.size > 0);
  return {
    accepted,
    rejected: rejection === undefined ? 0 : 1,
    frameError,
    events,
    replies,
    completed: messages.completed,
    waiting: requests.waiting,
    savedThread,
    rejection,
  };
}

export type ClaudeResult = ReturnType<typeof exerciseClaude>;
