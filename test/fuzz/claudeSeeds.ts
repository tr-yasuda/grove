import assert from "node:assert/strict";
import { sessionId, type ClaudeResult } from "./claudeTarget.ts";

type Expected = Partial<Omit<ClaudeResult, "frameError" | "rejected">>;
const init = { type: "system", subtype: "init", session_id: sessionId };
const result = {
  type: "result",
  subtype: "success",
  session_id: sessionId,
  stop_reason: "end_turn",
  is_error: false,
  result: "まとめ🌳",
};
const stream = {
  type: "stream_event",
  event: {
    type: "content_block_delta",
    delta: { type: "text_delta", text: "本文🌳" },
  },
};
const assistant = {
  type: "assistant",
  message: {
    content: [
      { type: "text", text: "本文🌳" },
      { type: "tool_use", name: "Read" },
    ],
  },
};
const readInput = { file_path: "作業.ts" };
function control(tool: string, input: object = readInput) {
  return {
    type: "control_request",
    request_id: "operation-1",
    request: {
      subtype: "can_use_tool",
      tool_name: tool,
      tool_use_id: "tool-1",
      input,
    },
  };
}
const read = control("Read");
const approval = {
  kind: "approval",
  text: '{\n  "tool": "Read",\n  "input": {\n    "file_path": "作業.ts"\n  }\n}',
  options: ["accept", "decline"],
} satisfies ClaudeResult["events"][number];
const cancel = { type: "control_cancel_request", request_id: "operation-1" };
const denied = {
  type: "control_response",
  response: {
    subtype: "success",
    request_id: "operation-1",
    response: { behavior: "deny", message: "Permission denied by Grove" },
  },
};

function transcript(name: string, frames: object[], expected: Expected) {
  return {
    name: `claude-${name}`,
    bytes: Buffer.from(
      frames.map((frame) => JSON.stringify(frame)).join("\r\n"),
    ),
    expected: {
      accepted: frames.length,
      events: [],
      replies: [],
      completed: false,
      waiting: false,
      savedThread: sessionId,
      rejection: undefined,
      ...expected,
    },
  };
}

export const claudeSeeds = [
  transcript("streamed-once", [init, stream, assistant, result], {
    events: [
      { kind: "delta", text: "本文🌳" },
      { kind: "command", text: "Read" },
    ],
    completed: true,
  }),
  transcript("assistant-without-stream", [init, assistant, result], {
    events: [
      { kind: "delta", text: "本文🌳" },
      { kind: "command", text: "Read" },
    ],
    completed: true,
  }),
  transcript("result-without-text", [init, result], {
    events: [{ kind: "delta", text: "まとめ🌳" }],
    completed: true,
  }),
  transcript("result-before-init", [result], {
    accepted: 0,
    savedThread: undefined,
    rejection: "会話を開始できません。",
  }),
  transcript("result-while-waiting", [init, read, result], {
    accepted: 2,
    events: [approval],
    waiting: true,
    rejection: "完了を確認できません。",
  }),
  transcript("withdrawal-before-result", [init, read, cancel, result], {
    events: [
      approval,
      { kind: "resolved", text: "" },
      { kind: "delta", text: "まとめ🌳" },
    ],
    completed: true,
  }),
  transcript("plan-mode-denied", [init, control("ExitPlanMode"), result], {
    events: [
      {
        kind: "error",
        text: "内容を確認できないか権限モードを変更する操作のため拒否しました。",
      },
      { kind: "delta", text: "まとめ🌳" },
    ],
    replies: [denied],
    completed: true,
  }),
  transcript(
    "question-with-free-input",
    [
      init,
      control("AskUserQuestion", {
        questions: [
          {
            question: "どの版？",
            options: [{ label: "安定版", description: "公開済み" }],
          },
          { question: "いつ？", options: [{ label: "今日" }] },
        ],
      }),
      cancel,
    ],
    {
      events: [
        { kind: "input", text: "どの版？\n安定版 — 公開済み" },
        { kind: "input", text: "いつ？\n今日" },
        { kind: "resolved", text: "" },
        { kind: "resolved", text: "" },
      ],
    },
  ),
  transcript(
    "foreign-session",
    [
      init,
      {
        ...stream,
        session_id: "12345678-1234-4234-8234-123456789abd",
      },
      result,
    ],
    {
      accepted: 1,
      rejection: "会話が一致しません。",
    },
  ),
  transcript("frame-after-result", [init, result, assistant], {
    accepted: 2,
    events: [{ kind: "delta", text: "まとめ🌳" }],
    completed: true,
    rejection: "終了後の応答です。",
  }),
];

export function checkClaudeExample(
  example: (typeof claudeSeeds)[number],
  { frameError, rejected, ...actual }: ClaudeResult,
) {
  assert.equal(frameError, false);
  assert.equal(rejected, example.expected.rejection === undefined ? 0 : 1);
  assert.deepEqual(actual, example.expected);
}
