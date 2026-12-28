import assert from "node:assert/strict";
import type {
  AgentEvent,
  ServerMessage,
} from "../../src/modules/codex/protocol.ts";
import { lineLimit, productionLimit } from "./framing.ts";
import type { exercise } from "./target.ts";

type ExpectedEvent = Omit<AgentEvent, "id" | "text"> & {
  text: string | RegExp;
};
type ExpectedLine = {
  message?: ServerMessage;
  exactParams?: ServerMessage["params"];
  events?: ExpectedEvent[];
  replies?: object[];
} | null;
type FuzzExample = {
  name: string;
  bytes: Buffer;
  lines: ExpectedLine[];
  frameError?: boolean;
};

const context = { threadId: "t", turnId: "u", itemId: "i" };
const changes = [{ path: "名.ts", diff: "+🌱" }];
const turn = { id: "u", status: "completed" };
const usage = {
  totalTokens: 12,
  inputTokens: 10,
  cachedInputTokens: 5,
  outputTokens: 2,
  reasoningOutputTokens: 1,
};
const tokenUsage = { total: usage, last: usage, modelContextWindow: 4096 };

function line(name: string, wire: object, expected: ExpectedLine): FuzzExample {
  return { name, bytes: Buffer.from(JSON.stringify(wire)), lines: [expected] };
}
function notification(
  name: string,
  method: string,
  params: object,
  expected: Exclude<ExpectedLine, null>,
) {
  return line(name, { method, params }, expected);
}
function item(
  name: string,
  state: "started" | "completed",
  type: string,
  fields: object,
  ...events: ExpectedEvent[]
) {
  return notification(
    name,
    `item/${state}`,
    { ...context, item: { id: "i", type, ...fields } },
    { events },
  );
}
function request(
  name: string,
  method: string,
  params: object,
  expected: Exclude<ExpectedLine, null>,
) {
  return line(
    name,
    { id: 7, method, params: { ...context, ...params } },
    expected,
  );
}
function sequence(name: string, ...parts: FuzzExample[]): FuzzExample {
  return {
    name,
    bytes: Buffer.from(parts.map(({ bytes }) => bytes.toString()).join("\r\n")),
    lines: parts.flatMap(({ lines }) => lines),
  };
}

const warning = notification(
  "warning",
  "warning",
  { message: "注意" },
  { events: [{ kind: "warning", text: "注意" }] },
);
const delta = notification(
  "agent-delta",
  "item/agentMessage/delta",
  { ...context, delta: "行🌱" },
  { events: [{ kind: "delta", text: "行🌱" }] },
);
const patch = notification(
  "patch-update",
  "item/fileChange/patchUpdated",
  { ...context, changes },
  {},
);
const fileRequest = request(
  "file-approval-without-patch",
  "item/fileChange/requestApproval",
  { reason: "修正理由", availableDecisions: ["accept", "decline"] },
  {
    events: [
      {
        kind: "approval",
        text: /この変更は許可できません/,
        options: ["decline"],
      },
    ],
    replies: [{ id: 7, result: { decision: "decline" } }],
  },
);
const fileCompleted = item(
  "file-completed",
  "completed",
  "fileChange",
  {
    status: "completed",
    changes,
  },
  { kind: "file", text: "完了\n名.ts" },
);
const messageFields = { text: "行🌱" };
const messageSeparator: ExpectedEvent = { kind: "delta", text: "\n\n" };

export const outputLimit = 32_768;
export function commandOutput(suffix: number) {
  return item("long-output", "completed", "commandExecution", {
    aggregatedOutput: `🌱${"a".repeat(suffix)}`,
  }).bytes;
}
const boundary = Buffer.alloc(lineLimit, 32);
const validSeeds: FuzzExample[] = [
  notification(
    "token-usage",
    "thread/tokenUsage/updated",
    { ...context, tokenUsage },
    {
      exactParams: { threadId: "t", turnId: "u", tokenUsage },
    },
  ),
  notification(
    "rate-limits",
    "account/rateLimits/updated",
    {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 42 },
        credits: { ignored: true },
      },
    },
    {
      exactParams: {
        rateLimits: { limitId: "codex", primary: { usedPercent: 42 } },
      },
    },
  ),
  line("initialize-reply", { id: 1, result: {} }, { message: { result: {} } }),
  line(
    "thread-reply",
    { id: 2, result: { thread: { id: "t" }, cwd: "/tmp" } },
    {
      message: { result: { thread: { id: "t" }, cwd: "/tmp" } },
    },
  ),
  line(
    "turn-reply",
    { id: 3, result: { turn } },
    { message: { result: { turn } } },
  ),
  line(
    "error-reply",
    { id: 3, error: { code: -1, message: "bad" } },
    {
      message: { error: { message: "bad" } },
    },
  ),
  notification(
    "turn-completed",
    "turn/completed",
    { threadId: "t", turn },
    {
      message: { params: { threadId: "t", turn } },
    },
  ),
  warning,
  delta,
  patch,
  request(
    "multiple-questions",
    "item/tool/requestUserInput",
    {
      questions: [
        {
          id: "colour",
          question: "色？",
          options: [{ label: "青", description: "blue" }],
        },
        { id: "size", question: "大きさ？" },
      ],
    },
    {
      events: [
        { kind: "input", text: "色？\n青 • blue" },
        { kind: "input", text: "大きさ？" },
      ],
      replies: [
        {
          id: 7,
          result: {
            answers: {
              colour: { answers: ["回答 1"] },
              size: { answers: ["回答 2"] },
            },
          },
        },
      ],
    },
  ),
  request(
    "secret-input-unsupported",
    "item/tool/requestUserInput",
    {
      questions: [{ id: "secret", question: "秘密の値？", isSecret: true }],
    },
    {},
  ),
  request(
    "command-approval",
    "item/commandExecution/requestApproval",
    {
      command: "pnpm test",
      availableDecisions: ["accept", "decline", "acceptForSession"],
    },
    {
      events: [
        { kind: "approval", text: /pnpm test/, options: ["decline", "accept"] },
      ],
      replies: [{ id: 7, result: { decision: "accept" } }],
    },
  ),
  fileRequest,
  request(
    "permission-approval",
    "item/permissions/requestApproval",
    {
      permissions: { network: { enabled: true }, fileSystem: null },
    },
    {
      events: [
        {
          kind: "approval",
          text: /このターンのみ/,
          options: ["decline", "accept"],
        },
      ],
      replies: [
        {
          id: 7,
          result: {
            scope: "turn",
            permissions: { network: { enabled: true } },
          },
        },
      ],
    },
  ),
  request("unknown-rpc-unsupported", "future/operation", { command: 42 }, {}),
  notification(
    "unknown-notification-ignored",
    "future/notice",
    { item: 42 },
    {},
  ),
  item(
    "command-started",
    "started",
    "commandExecution",
    {
      command: "pnpm test",
    },
    { kind: "command", text: "pnpm test" },
  ),
  item(
    "command-completed",
    "completed",
    "commandExecution",
    {
      status: "failed",
      exitCode: 17,
      aggregatedOutput: "check failed",
    },
    { kind: "output", text: "失敗\n終了コード 17\ncheck failed" },
  ),
  item("message-started", "started", "agentMessage", messageFields),
  item(
    "message-completed",
    "completed",
    "agentMessage",
    messageFields,
    { kind: "delta", text: "行🌱" },
    messageSeparator,
  ),
  item(
    "file-started",
    "started",
    "fileChange",
    {
      status: "inProgress",
      changes,
    },
    { kind: "file", text: "実行中\n名.ts" },
  ),
  fileCompleted,
  item(
    "mcp-started",
    "started",
    "mcpToolCall",
    {
      server: "repo",
      tool: "list",
      status: "inProgress",
    },
    { kind: "tool", text: "repo list 実行中" },
  ),
  item(
    "mcp-completed",
    "completed",
    "mcpToolCall",
    {
      server: "repo",
      tool: "list",
      status: "completed",
    },
    { kind: "tool", text: "repo list 完了" },
  ),
  item(
    "web-search-started",
    "started",
    "webSearch",
    {
      status: "inProgress",
    },
    { kind: "tool", text: "webSearch 実行中" },
  ),
  item(
    "web-search-completed",
    "completed",
    "webSearch",
    {
      status: "completed",
    },
    { kind: "tool", text: "webSearch 完了" },
  ),
  sequence(
    "streamed-text-once",
    delta,
    item(
      "stream-completed",
      "completed",
      "agentMessage",
      messageFields,
      messageSeparator,
    ),
  ),
  sequence(
    "approval-follows-patch",
    patch,
    notification(
      "other-item-patch",
      "item/fileChange/patchUpdated",
      {
        ...context,
        itemId: "other",
        changes: [{ path: "別.ts", diff: "+別の項目" }],
      },
      {},
    ),
    {
      ...fileRequest,
      lines: [
        {
          events: [
            {
              kind: "approval",
              text: /\+🌱/,
              options: ["decline", "accept"],
              fileApproval: { reason: "修正理由", changes },
            },
          ],
          replies: [{ id: 7, result: { decision: "accept" } }],
        },
      ],
    },
    fileCompleted,
    fileRequest,
  ),
];

export const seeds: FuzzExample[] = [
  ...validSeeds,
  ...(
    [
      [32_766, `🌱${"a".repeat(32_766)}`],
      [32_767, `…\n${"a".repeat(32_767)}`],
      [32_768, `…\n${"a".repeat(32_768)}`],
    ] as const
  ).map(([suffix, text]) => ({
    name: `unicode-output-tail-${suffix}`,
    bytes: commandOutput(suffix),
    lines: [{ events: [{ kind: "output" as const, text }] }],
  })),
  line("invalid-rpc-id", { id: false, result: {} }, null),
  line(
    "ambiguous-reply",
    { id: 1, result: {}, error: { message: "bad" } },
    null,
  ),
  line(
    "invalid-delta",
    { method: "item/agentMessage/delta", params: { delta: 42 } },
    null,
  ),
  line(
    "session-grant-unsupported",
    {
      id: 7,
      method: "item/fileChange/requestApproval",
      params: { ...context, grantRoot: "/tmp" },
    },
    null,
  ),
  {
    name: "decode-stops-input",
    bytes: Buffer.concat([warning.bytes, Buffer.from("\n[\n"), delta.bytes]),
    lines: [...warning.lines, null],
  },
  { name: "empty-stream", bytes: Buffer.alloc(0), lines: [] },
  { name: "empty-lines", bytes: Buffer.from("\r\n\n"), lines: [null] },
  {
    name: "bom-not-part-of-json",
    bytes: Buffer.from("\uFEFF{}\n"),
    lines: [null],
  },
  { name: "embedded-cr", bytes: Buffer.from("a\rb"), lines: [null] },
  { name: "bad-utf8", bytes: Buffer.from([0xff]), lines: [], frameError: true },
  {
    name: "incomplete-utf8",
    bytes: Buffer.from([0xf0, 0x9f]),
    lines: [],
    frameError: true,
  },
  {
    name: "surrogate-utf8",
    bytes: Buffer.from([0xed, 0xa0, 0x80]),
    lines: [],
    frameError: true,
  },
  { name: "short-bound-eof", bytes: boundary, lines: [null] },
  {
    name: "short-bound-crlf",
    bytes: Buffer.concat([boundary, Buffer.from("\r\n")]),
    lines: [null],
  },
  {
    name: "short-bound-eof-cr",
    bytes: Buffer.concat([boundary, Buffer.from("\r")]),
    lines: [],
    frameError: true,
  },
  {
    name: "frame-error-preserves-complete-prefix",
    bytes: Buffer.concat([
      warning.bytes,
      Buffer.from([10, 0xc2, 10]),
      delta.bytes,
    ]),
    lines: warning.lines,
    frameError: true,
  },
];

export function* productionBoundaryExamples(): Generator<FuzzExample> {
  for (const [name, suffix, frameError] of [
    ["production-bound-eof", "", false],
    ["production-bound-crlf", "\r\n", false],
    ["production-bound-overflow", "x", true],
    ["production-bound-eof-cr", "\r", true],
  ] as const) {
    const bytes = Buffer.alloc(productionLimit + suffix.length, 32);
    bytes.set(warning.bytes);
    bytes.write(suffix, productionLimit);
    yield { name, bytes, lines: frameError ? [] : warning.lines, frameError };
  }
}

export function checkExample(
  example: FuzzExample,
  result: ReturnType<typeof exercise>,
) {
  const { observations, frameError } = result;
  assert.equal(frameError, example.frameError ?? false, "frame rejection");
  assert.equal(
    observations.length,
    example.lines.length,
    "processed line count",
  );
  for (const [index, expected] of example.lines.entries()) {
    const actual = observations[index];
    if (expected === null) {
      assert.equal(actual, null, `line ${index + 1} must be rejected`);
      continue;
    }
    assert.ok(actual, `line ${index + 1} must be accepted`);
    if (expected.message)
      assert.partialDeepStrictEqual(actual.message, expected.message);
    if (expected.exactParams)
      assert.deepEqual(actual.message.params, expected.exactParams);
    assert.deepEqual(actual.replies, expected.replies ?? []);
    assert.equal(
      actual.events.length,
      expected.events?.length ?? 0,
      "event count",
    );
    for (const [eventIndex, event] of (expected.events ?? []).entries()) {
      const actualEvent: AgentEvent = actual.events[eventIndex];
      const { id: _promptId, text, ...details } = actualEvent;
      const { text: expectedText, ...expectedDetails } = event;
      if (expectedText instanceof RegExp) assert.match(text, expectedText);
      else assert.equal(text, expectedText);
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(details).filter(([, value]) => value !== undefined),
        ),
        expectedDetails,
      );
    }
  }
}
