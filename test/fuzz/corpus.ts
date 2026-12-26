import { xoroshiro128plus } from "pure-rand/generator/xoroshiro128plus";
import { uniformInt } from "pure-rand/distribution/uniformInt";

// Synthetic messages only. Never train on prompts, repositories or profiles.
const context = { threadId: "t", turnId: "u", itemId: "i" };
const changes = [{ path: "名.ts", diff: "+🌱" }];
const turn = { id: "u", status: "completed" };
const questions = [
  {
    id: "q",
    question: "色？",
    isSecret: false,
    options: [{ label: "青", description: "blue" }],
  },
];
const counts = {
  totalTokens: 12,
  inputTokens: 10,
  cachedInputTokens: 5,
  outputTokens: 2,
  reasoningOutputTokens: 1,
};
const samples: unknown[] = [
  {
    method: "thread/tokenUsage/updated",
    params: {
      ...context,
      tokenUsage: { total: counts, last: counts, modelContextWindow: 4096 },
    },
  },
  {
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex", primary: { usedPercent: 42 } } },
  },
  { id: 1, result: {} },
  { id: 2, result: { thread: { id: "t" }, cwd: "/tmp" } },
  { id: 3, result: { turn } },
  { id: 3, error: { code: -1, message: "bad" } },
  { method: "turn/completed", params: { threadId: "t", turn } },
  { method: "warning", params: { message: "注意" } },
  { method: "item/agentMessage/delta", params: { ...context, delta: "行🌱" } },
  { method: "item/fileChange/patchUpdated", params: { ...context, changes } },
  {
    id: 7,
    method: "item/tool/requestUserInput",
    params: { ...context, questions },
  },
  ...["commandExecution", "fileChange", "permissions"].map((kind) => ({
    id: 9,
    method: `item/${kind}/requestApproval`,
    params: {
      ...context,
      ...(kind === "permissions"
        ? { permissions: { network: { enabled: true } } }
        : { availableDecisions: ["accept", "decline"] }),
    },
  })),
  ...[
    "commandExecution",
    "agentMessage",
    "fileChange",
    "mcpToolCall",
    "webSearch",
  ].flatMap((type) =>
    ["started", "completed"].map((state) => ({
      method: `item/${state}`,
      params: {
        ...context,
        item: {
          id: "i",
          type,
          changes,
          text: "hello",
          command: "test",
          status: "completed",
          exitCode: 0,
          aggregatedOutput: "ok",
        },
      },
    })),
  ),
];
export const lineLimit = 512; // Reduce the production bound to hit its edges frequently.
const payloads = samples.map((sample) => Buffer.from(JSON.stringify(sample)));
// Put an astral character on both sides of the output truncation boundary.
const outputLimit = 32_768;
function commandOutput(suffix: number) {
  return Buffer.from(
    JSON.stringify({
      method: "item/completed",
      params: {
        ...context,
        item: {
          id: "i",
          type: "commandExecution",
          aggregatedOutput: `🌱${"a".repeat(suffix)}`,
        },
      },
    }),
  );
}
const largeOutputs = [outputLimit - 2, outputLimit - 1, outputLimit].map(
  commandOutput,
);
export const expectedSeedMessages = payloads.length + largeOutputs.length + 1;
const boundary = Buffer.alloc(lineLimit, 32);
export const seeds = [
  ...payloads,
  ...largeOutputs,
  Buffer.from(""),
  Buffer.from("\r\n\n"),
  Buffer.from("\uFEFF{}\n"),
  Buffer.from("a\rb"),
  Buffer.from([0xff]),
  Buffer.from([0xf0, 0x9f]),
  Buffer.from([0xed, 0xa0, 0x80]),
  boundary,
  Buffer.concat([boundary, Buffer.from("\r\n")]),
  Buffer.concat([boundary, Buffer.from("\r")]),
  Buffer.concat([payloads[0], Buffer.from("\n"), Buffer.from([0xc2, 10])]),
];
const maxSize = lineLimit * 4;
const replacements = [
  "null",
  "0",
  "-1",
  "true",
  '""',
  '"😀"',
  '"accept"',
  '"\\ud800"',
  "{}",
  "[]",
  "[null]",
  '{"id":false}',
];
const dictionary = [
  "\r",
  "\n",
  "\r\n",
  '"',
  ":",
  "[",
  "]",
  "\\",
  ...replacements,
].map((token) => Buffer.from(token));
const pick = <T>(choices: readonly T[], draw: (n: number) => number) =>
  choices[draw(choices.length)];

export function createMutator(seed: number) {
  const rng = xoroshiro128plus(seed);
  const draw = (count: number) => uniformInt(rng, 0, count - 1);
  return (corpus: readonly Buffer[]) => {
    const source = pick(corpus, draw);
    const offset = draw(source.length + 1);
    const end = offset + draw(source.length - offset + 1);
    const splice = (insert: Buffer, removeTo = offset) =>
      Buffer.concat([
        source.subarray(0, offset),
        insert,
        source.subarray(removeTo),
      ]).subarray(0, maxSize);
    if (source.length > maxSize) {
      const suffix = outputLimit + draw(7) - 3;
      return commandOutput(suffix);
    }
    switch (draw(8)) {
      case 0:
        return splice(Buffer.alloc(0), end);
      case 1:
        return splice(Buffer.from([draw(256)]), offset + 1);
      case 2:
        return splice(pick(dictionary, draw));
      case 3:
        return splice(source.subarray(offset, end));
      case 4:
        return Buffer.concat([
          source,
          Buffer.from(draw(2) ? "\n" : "\r\n"),
          pick(corpus, draw),
        ]).subarray(0, maxSize);
      case 5:
        return splice(Buffer.alloc(draw(lineLimit + 1), draw(256)));
      default: {
        // Replace a value token, preserving the containing JSON more often than
        // byte-only mutation. Keep keys unchanged.
        const text = pick(payloads, draw).toString();
        const tokens = [
          ...text.matchAll(/"(?:[^"\\]|\\.)*"|true|false|\d+/g),
        ].filter((match) => text[match.index + match[0].length] !== ":");
        const token = pick(tokens, draw);
        return Buffer.from(
          text.slice(0, token.index) +
            pick(replacements, draw) +
            text.slice(token.index + token[0].length),
        );
      }
    }
  };
}
