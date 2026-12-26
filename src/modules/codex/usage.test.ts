import { expect, it } from "vitest";
import { decodeMessage } from "./decode.ts";
import { updateUsage, limitsMethod, tokenMethod, type Usage } from "./usage.ts";

it("同じ通知を再加算せず、異なるターンと不正な使用量は無視する", () => {
  const breakdown = {
    totalTokens: 12,
    inputTokens: 10,
    cachedInputTokens: 4,
    outputTokens: 2,
    reasoningOutputTokens: 0,
  };
  const params = {
    threadId: "T",
    turnId: "A",
    tokenUsage: { total: breakdown, last: breakdown },
  };
  const store = (state: Usage, data: unknown) =>
    updateUsage(state, tokenMethod, data, "T", "A", 10);
  const snapshot = store({ quotas: [] }, params);
  expect(store(snapshot, params)).toEqual(snapshot);
  for (const malformed of [
    { ...params, turnId: "B" },
    { ...params, threadId: "different" },
    { ...params, turnId: undefined },
    {
      ...params,
      tokenUsage: { total: { ...breakdown, totalTokens: -1 }, last: breakdown },
    },
  ]) {
    expect(store(snapshot, malformed)).toBe(snapshot);
  }
  const decoded = decodeMessage(
    JSON.stringify({
      method: tokenMethod,
      params: { tokenUsage: { total: {} }, data: "unknown" },
    }),
  );
  expect(decoded.params).toBeUndefined();
});
it("利用枠の差分通知で未更新の枠と観測日時を保持し、別の枠に混ぜない", () => {
  const first = updateUsage(
    { quotas: [] },
    limitsMethod,
    {
      rateLimits: {
        primary: { usedPercent: 0 },
        secondary: { usedPercent: 85 },
      },
    },
    "T",
    "A",
    100,
  );
  const next = updateUsage(
    first,
    limitsMethod,
    {
      rateLimits: {
        limitId: "codex",
        secondary: null,
        primary: { usedPercent: 70 },
      },
    },
    "T",
    "A",
    200,
  );
  expect(next.quotas[0].primary?.observedAt).toBe(200);
  expect(next.quotas[0].secondary).toEqual({
    usedPercent: 85,
    observedAt: 100,
  });
  const other = updateUsage(
    next,
    limitsMethod,
    { rateLimits: { limitId: "other", secondary: { usedPercent: 2 } } },
    "T",
    "A",
    300,
  );
  expect(other.quotas[0].primary).toBeUndefined();
  expect(other.quotas[1]).toEqual(next.quotas[0]);
  expect(
    updateUsage(
      other,
      limitsMethod,
      { rateLimits: { primary: { usedPercent: 101 } } },
      "T",
      "A",
      400,
    ),
  ).toBe(other);
});
