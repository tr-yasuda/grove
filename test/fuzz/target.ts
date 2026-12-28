import assert from "node:assert/strict";
import { toUSVString } from "node:util";
import { exerciseFraming } from "./framing.ts";
import { DecodeError, decodeMessage } from "../../src/modules/codex/decode.ts";
import { TurnActivity } from "../../src/modules/codex/activity.ts";
import { ServerRequests } from "../../src/modules/codex/requests.ts";
import type {
  AgentEvent,
  ServerMessage,
} from "../../src/modules/codex/protocol.ts";

type ObservedLine = {
  message: ServerMessage;
  events: AgentEvent[];
  replies: object[];
};

function checkEnvelope(line: string, message: ServerMessage) {
  const wire: unknown = JSON.parse(line);
  assert.ok(wire !== null && typeof wire === "object" && !Array.isArray(wire));
  const id = "id" in wire ? wire.id : undefined;
  const method = "method" in wire ? wire.method : undefined;
  assert.equal(message.method, method);
  assert.equal(message.id, id);
  if ("method" in wire) {
    assert.ok(typeof method === "string" && method.length > 0);
    assert.ok(!("result" in wire) && !("error" in wire));
  } else {
    assert.ok("id" in wire && !("params" in wire));
    assert.notEqual("result" in wire, "error" in wire);
    if ("result" in wire) {
      const result = wire.result;
      assert.ok(result && typeof result === "object" && !Array.isArray(result));
      assert.ok(message.result && !message.error);
    } else {
      const error = "error" in wire ? wire.error : undefined;
      assert.ok(error && typeof error === "object" && "message" in error);
      assert.equal(typeof error.message, "string");
      assert.equal(message.error?.message, error.message);
      assert.equal(message.result, undefined);
    }
  }
  if ("id" in wire)
    assert.ok(typeof id === "string" || Number.isSafeInteger(id));
}

function observe(lines: string[]) {
  const observed: (ObservedLine | null)[] = [];
  const events: AgentEvent[] = [];
  const replies: object[] = [];
  const seenPrompts = new Set<string>();
  const emit = (event: AgentEvent) => {
    assert.equal(typeof event.text, "string");
    assert.equal(
      toUSVString(event.text),
      event.text,
      "event text must survive SQLite UTF-8",
    );
    if (event.kind === "input" || event.kind === "approval") {
      assert.ok(
        event.id && !seenPrompts.has(event.id),
        "prompt needs a fresh ID",
      );
      seenPrompts.add(event.id);
    }
    events.push(event);
  };
  const activity = new TurnActivity(emit);
  const requests = new ServerRequests(
    emit,
    (reply) => replies.push(reply),
    activity.pendingPatches,
  );
  for (const line of lines) {
    let message: ServerMessage;
    try {
      message = decodeMessage(line);
    } catch (error) {
      if (!(error instanceof DecodeError)) throw error;
      observed.push(null);
      break;
    }
    checkEnvelope(line, message);
    const { method, params = {}, id } = message;
    if (method !== undefined && id === undefined)
      activity.event(method, params);
    else if (
      method !== undefined &&
      id !== undefined &&
      requests.handle(method, params, id)
    ) {
      assert.ok(events.length > 0, "accepted request needs a prompt");
      const promptKind =
        method === "item/tool/requestUserInput" ? "input" : "approval";
      // Each answer can cause another question to be emitted for the same RPC.
      for (const [index, prompt] of events.entries()) {
        const { id: promptId, kind, options } = prompt;
        assert.ok(promptId);
        assert.equal(kind, promptKind);
        let answer = `回答 ${index + 1}`;
        if (kind === "approval") {
          assert.ok(options?.length);
          assert.throws(() => requests.answer(promptId, "acceptForSession"));
          if (
            method === "item/fileChange/requestApproval" &&
            options.includes("accept")
          )
            assert.ok(
              prompt.fileApproval?.changes.length,
              "approval must show the patch",
            );
          answer = options.includes("accept") ? "accept" : options[0];
        }
        requests.answer(promptId, answer);
        assert.throws(() => requests.answer(promptId, answer));
      }
      assert.equal(
        replies.length,
        1,
        "server call should have one terminal reply",
      );
      assert.deepEqual(Object.keys(replies[0]).sort(), ["id", "result"]);
      assert.equal("id" in replies[0] && replies[0].id, id);
    } else {
      assert.deepEqual(events, []);
      assert.deepEqual(replies, []);
    }
    observed.push({
      message,
      events: events.splice(0),
      replies: replies.splice(0),
    });
  }
  return observed;
}

export function exercise(bytes: Buffer) {
  const { lines, frameError } = exerciseFraming(bytes);
  const observed = observe(lines);
  const rejected = observed.at(-1) === null ? 1 : 0;
  return {
    observations: observed,
    accepted: observed.length - rejected,
    rejected,
    frameError,
  };
}
