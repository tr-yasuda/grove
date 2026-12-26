import assert from "node:assert/strict";
import { z } from "zod";
import {
  updateUsage,
  tokenMethod,
  limitsMethod,
  type Usage,
} from "../src/modules/codex/usage.ts";
import { quint } from "./quintCli.ts";
const file = "specs/Usage.qnt";
quint("typecheck", file);
const [normal, add, drop, foreign, cap, negative, ...lines] = quint(
  "repl",
  "-q",
  "--backend=typescript",
  "-r",
  file + "::Usage",
  "safe(0)",
  "safe(1)",
  "safe(2)",
  "safe(3)",
  "safe(4)",
  "safe(5)",
  "pairs",
)
  .trim()
  .split(/\r?\n/);
assert.deepEqual(
  [normal, add, drop, foreign, cap, negative],
  ["true", "false", "false", "false", "false", "false"],
);
const event = z.int().min(0).max(7);
const count = z.int().min(0).max(2);
const rows = z
  .array(z.tuple([event, event, count, z.literal([0, 1, 101]), count]))
  .length(64)
  .parse(JSON.parse(lines.join("\n")));
assert.equal(new Set(rows.map((row) => row.slice(0, 2).join(","))).size, 64);
function step(state: Usage, kind: number) {
  if (kind === 2 || kind === 3 || kind === 6 || kind === 7)
    return updateUsage(
      state,
      limitsMethod,
      {
        rateLimits: {
          [kind === 3 ? "secondary" : "primary"]: {
            usedPercent: kind === 6 ? 101 : kind === 7 ? -1 : 1,
          },
        },
      },
      "thread",
      "turn",
      1,
    );
  const value = kind === 0 ? 1 : 2;
  const counts = {
    totalTokens: value,
    inputTokens: value,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
  return updateUsage(
    state,
    tokenMethod,
    {
      threadId: kind === 5 ? "other" : "thread",
      turnId: kind === 4 ? "other" : "turn",
      tokenUsage: { total: counts, last: counts },
    },
    "thread",
    "turn",
    1,
  );
}
for (const [first, second, tokens, primary, secondary] of rows) {
  const result = step(step({ quotas: [] }, first), second);
  assert.deepEqual(
    [
      result.tokens?.total.totalTokens ?? 0,
      result.quotas[0]?.primary?.usedPercent ?? 0,
      result.quotas[0]?.secondary?.usedPercent ?? 0,
    ],
    [tokens, primary, secondary],
  );
}
