import { z } from "zod";

export function canMerge(
  current: boolean,
  mergeable: boolean,
  approved: boolean,
  checksPassed: boolean,
) {
  return current && mergeable && approved && checksPassed;
}

// Keep the strict limit from the GitHub merge policy even when a total is available.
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

export const branch = z
  .string()
  .min(1)
  .max(255)
  // Literal branch names only. Never expand Git's previous-checkout syntax.
  .refine(
    (value) =>
      value !== "HEAD" &&
      !value.startsWith("-") &&
      !value.endsWith(".") &&
      !value.includes("..") &&
      !value.includes("@{") &&
      !/[~^:?*[\\\p{Cs}]/u.test(value) &&
      [...value].every(
        (char) => char.charCodeAt(0) > 32 && char.charCodeAt(0) !== 127,
      ) &&
      value
        .split("/")
        .every(
          (part) =>
            part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"),
        ),
  );
