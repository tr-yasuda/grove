import { expect, it } from "vitest";
import { decodeMessage } from "./decode.ts";
import { updateUsage, usageSchema, type Usage } from "./usage.ts";

const tokenNotification = "thread/tokenUsage/updated";
const quotaNotification = "account/rateLimits/updated";
const threadId = "thread-1";
const turnId = "turn-1";
const total = {
  totalTokens: 12,
  inputTokens: 10,
  cachedInputTokens: 4,
  outputTokens: 2,
  reasoningOutputTokens: 0,
};
const last = {
  totalTokens: 6,
  inputTokens: 5,
  cachedInputTokens: 1,
  outputTokens: 1,
  reasoningOutputTokens: 0,
};
const quotas = [
  { id: "preserved", primary: { usedPercent: 20, observedAt: 9 } },
];

it("利用量の累計をそのまま保存し、同じ通知が再度届いても加算しない", () => {
  const params = {
    threadId,
    turnId,
    tokenUsage: { total, last, modelContextWindow: 4096 },
  };
  const wire = JSON.stringify({ method: tokenNotification, params });
  expect(decodeMessage(wire)).toEqual({ method: tokenNotification, params });

  const snapshot = updateUsage(
    { quotas },
    tokenNotification,
    params,
    threadId,
    turnId,
    10,
  );
  expect(snapshot).toEqual({
    quotas,
    tokens: { total, last, modelContextWindow: 4096, observedAt: 10 },
  });
  const repeated = updateUsage(
    snapshot,
    tokenNotification,
    params,
    threadId,
    turnId,
    11,
  );
  const expected = {
    quotas,
    tokens: { total, last, modelContextWindow: 4096, observedAt: 11 },
  };
  expect(repeated).toEqual(expected);
  expect(usageSchema.parse(JSON.parse(JSON.stringify(repeated)))).toEqual(
    expected,
  );
});

it("別会話、別ターン、または不正な利用量で保存済みの累計を更新しない", () => {
  const previous: Usage = { quotas, tokens: { total, last, observedAt: 10 } };
  const incoming = { total: { ...total, totalTokens: 100 }, last };
  const params = { threadId, turnId, tokenUsage: incoming };
  for (const malformed of [
    { ...params, turnId: "turn-2" },
    { ...params, threadId: "thread-2" },
    { ...params, turnId: undefined },
    { ...params, turnId: "" },
    { ...params, threadId: "" },
    { ...params, tokenUsage: { total: { ...total, totalTokens: -1 }, last } },
  ]) {
    expect(
      updateUsage(previous, tokenNotification, malformed, threadId, turnId, 99),
    ).toEqual({
      quotas,
      tokens: { total, last, observedAt: 10 },
    });
  }
  expect(
    decodeMessage(
      JSON.stringify({
        method: tokenNotification,
        params: { tokenUsage: { total: {} } },
      }),
    ),
  ).toEqual({ method: tokenNotification, params: undefined });
});

it("利用枠の差分通知で未更新の枠と観測日時を保持し、別の枠に混ぜない", () => {
  const first = updateUsage(
    { quotas: [] },
    quotaNotification,
    {
      rateLimits: {
        primary: { usedPercent: 0 },
        secondary: { usedPercent: 85 },
      },
    },
    threadId,
    turnId,
    100,
  );
  expect(first.quotas).toEqual([
    {
      id: "codex",
      primary: { usedPercent: 0, observedAt: 100 },
      secondary: { usedPercent: 85, observedAt: 100 },
    },
  ]);
  const next = updateUsage(
    first,
    quotaNotification,
    {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 70 },
        secondary: null,
      },
    },
    threadId,
    turnId,
    200,
  );
  const updatedCodex = {
    id: "codex",
    primary: { usedPercent: 70, observedAt: 200 },
    secondary: { usedPercent: 85, observedAt: 100 },
  };
  expect(next.quotas).toEqual([updatedCodex]);
  const other = updateUsage(
    next,
    quotaNotification,
    { rateLimits: { limitId: "other", secondary: { usedPercent: 2 } } },
    threadId,
    turnId,
    300,
  );
  expect(other.quotas).toEqual([
    { id: "other", secondary: { usedPercent: 2, observedAt: 300 } },
    updatedCodex,
  ]);
});

it("使用率が100%を超えても保存し、負数・非有限値・文字列で上書きしない", () => {
  const store = (previous: Usage, usedPercent: unknown) =>
    updateUsage(
      previous,
      quotaNotification,
      {
        rateLimits: {
          primary: {
            usedPercent,
            resetsAt: 1_750_000_000,
            windowDurationMins: 300,
          },
          secondary: { usedPercent: 12.5 },
        },
      },
      threadId,
      turnId,
      400,
    );
  const snapshot = store({ quotas: [] }, 101);
  const expected = {
    quotas: [
      {
        id: "codex",
        primary: {
          usedPercent: 101,
          resetsAt: 1_750_000_000,
          windowDurationMins: 300,
          observedAt: 400,
        },
        secondary: { usedPercent: 12.5, observedAt: 400 },
      },
    ],
  };
  expect(snapshot).toEqual(expected);
  expect(usageSchema.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(
    expected,
  );
  for (const invalid of [-1, Infinity, -Infinity, NaN, "101", null]) {
    expect(store(snapshot, invalid)).toEqual(expected);
  }
});

it("未知の通知、値のない利用枠、不正な枠 ID やリセット日時は無視する", () => {
  const primary = { usedPercent: 5 };
  const previous: Usage = { quotas };
  const ignored = [
    { method: "account/futureQuota", rateLimits: { limitId: "new", primary } },
    {
      method: quotaNotification,
      rateLimits: { limitId: "new", primary: null },
    },
    { method: quotaNotification, rateLimits: { limitId: "!prefix", primary } },
    { method: quotaNotification, rateLimits: { limitId: "suffix!", primary } },
    {
      method: quotaNotification,
      rateLimits: {
        limitId: "new",
        primary: { ...primary, resetsAt: 8_640_000_000_001 },
      },
    },
  ];
  for (const { method, rateLimits } of ignored) {
    expect(
      updateUsage(previous, method, { rateLimits }, threadId, turnId, 200),
    ).toEqual({
      quotas: [
        { id: "preserved", primary: { usedPercent: 20, observedAt: 9 } },
      ],
    });
  }
});

it("利用枠は最近更新された16件まで保持し、同じ枠は最新の値に更新する", () => {
  const record = (previous: Usage, limitId: string, usedPercent: number) =>
    updateUsage(
      previous,
      quotaNotification,
      { rateLimits: { limitId, primary: { usedPercent } } },
      threadId,
      turnId,
      usedPercent * 10,
    );
  let usage: Usage = { quotas: [] };
  for (let index = 0; index < 18; index++)
    usage = record(usage, `quota-${index}`, index);
  expect(usage.quotas.map(({ id }) => id)).toEqual([
    "quota-17",
    "quota-16",
    "quota-15",
    "quota-14",
    "quota-13",
    "quota-12",
    "quota-11",
    "quota-10",
    "quota-9",
    "quota-8",
    "quota-7",
    "quota-6",
    "quota-5",
    "quota-4",
    "quota-3",
    "quota-2",
  ]);
  const refreshed = record(usage, "quota-5", 25);
  expect(refreshed.quotas).toHaveLength(16);
  expect(refreshed.quotas[0]).toEqual({
    id: "quota-5",
    primary: { usedPercent: 25, observedAt: 250 },
  });
  expect(refreshed.quotas.filter(({ id }) => id === "quota-5")).toHaveLength(1);
  expect(refreshed.quotas.at(-1)?.id).toBe("quota-2");
});
