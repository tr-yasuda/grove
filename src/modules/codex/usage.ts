import { z } from "zod";

// Only keep numerical values and quota bucket IDs. Unknown account fields,
// credits and profile data are not forwarded to the renderer or logs.
const count = z.int().nonnegative();
const breakdown = z.object({
  totalTokens: count,
  inputTokens: count,
  cachedInputTokens: count,
  cacheWriteInputTokens: count.optional(),
  outputTokens: count,
  reasoningOutputTokens: count,
});
const tokens = z.object({
  total: breakdown,
  last: breakdown,
  modelContextWindow: z.int().positive().nullish(),
});
const instant = count.max(8_640_000_000_000_000); // ECMAScript Date range in ms.
const windowSchema = z.object({
  // RateLimitWindow allows overage. Keep the actual percentage in history.
  usedPercent: z.number().nonnegative(),
  windowDurationMins: z.int().positive().nullish(),
  resetsAt: count.max(8_640_000_000_000).nullish(),
});
const bucket = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[\w./-]+$/);
const rateLimits = z.object({
  limitId: bucket.nullish(),
  primary: windowSchema.nullish(),
  secondary: windowSchema.nullish(),
});
const tokenUpdate = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
  tokenUsage: tokens,
});
const rateUpdate = z.object({
  rateLimits,
  threadId: z.undefined().optional(),
  turnId: z.undefined().optional(),
});
export const tokenMethod = "thread/tokenUsage/updated";
export const limitsMethod = "account/rateLimits/updated";

// Unsupported protocol versions should not stop an otherwise valid turn.
export function decodeUsage(method: string, params: unknown) {
  if (method === tokenMethod) return tokenUpdate.safeParse(params).data;
  if (method === limitsMethod) return rateUpdate.safeParse(params).data;
}

const observedWindow = windowSchema.extend({ observedAt: instant });
const observedQuota = z.object({
  id: bucket,
  primary: observedWindow.optional(),
  secondary: observedWindow.optional(),
});
// Keep memory bounded even if a peer advertises a new bucket on every update.
const MAX_BUCKETS = 16;
export const usageSchema = z.object({
  tokens: tokens.extend({ observedAt: instant }).optional(),
  quotas: z.array(observedQuota).max(MAX_BUCKETS),
});
export type Usage = z.infer<typeof usageSchema>;

export function updateUsage(
  previous: Usage,
  method: string,
  params: unknown,
  thread: string | undefined,
  turn: string | undefined,
  observedAt: number,
): Usage {
  const update = decodeUsage(method, params);
  if (!update) return previous;
  if ("tokenUsage" in update) {
    if (update.threadId !== thread || update.turnId !== turn) return previous;
    // The protocol reports cumulative totals. Repeated notifications replace
    // the snapshot and do not add the last response to it again.
    return { ...previous, tokens: { ...update.tokenUsage, observedAt } };
  }
  const { limitId, primary, secondary } = update.rateLimits;
  if (!primary && !secondary) return previous;
  const id = limitId ?? "codex";
  const existing = previous.quotas.find((quota) => quota.id === id);
  const quota = {
    id,
    primary: primary ? { ...primary, observedAt } : existing?.primary,
    secondary: secondary ? { ...secondary, observedAt } : existing?.secondary,
  };
  return {
    ...previous,
    quotas: [quota, ...previous.quotas.filter((item) => item.id !== id)].slice(
      0,
      MAX_BUCKETS,
    ),
  };
}
