import { z } from "zod";

export function canMerge(
  current: boolean,
  mergeable: boolean,
  approved: boolean,
  checksPassed: boolean,
) {
  return current && mergeable && approved && checksPassed;
}

// gh pr list may return only the first 100 checks. At the boundary we
// cannot distinguish a complete list from one with hidden failures.
const CHECK_LIST_LIMIT = 100;
export function completeChecks(count: number) {
  return count > 0 && count < CHECK_LIST_LIMIT;
}

export const mergeMethod = z.enum(["merge", "squash", "rebase"]);
// Shared by every session and dialog handled by this desktop process.
const pending = new Set<string>();
export async function withMerge<T>(
  request: { repository: string; number: number; method: string },
  run: (method: z.infer<typeof mergeMethod>) => Promise<T>,
) {
  const method = mergeMethod.parse(request.method);
  const key = request.repository.toLowerCase() + "#" + request.number;
  if (pending.has(key))
    throw Error(
      "同じ PR のマージを処理中です。GitHub で結果を確認してください。",
    );
  pending.add(key);
  try {
    return await run(method);
  } finally {
    pending.delete(key);
  }
}
