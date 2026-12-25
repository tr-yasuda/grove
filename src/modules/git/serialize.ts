import { resolve } from "node:path";
// Avoid concurrent saves with the same expected text and including an in-flight
// temporary editor file in a checkpoint. Different worktrees do not block each other.
const worktreeQueues = new Map<string, Promise<void>>();
export async function withWorktreeLock<T>(
  cwd: string,
  operation: () => Promise<T>,
) {
  const key = resolve(cwd);
  const previous = worktreeQueues.get(key) ?? Promise.resolve();
  const next = previous.then(operation);
  const settled = next.then(
    () => {},
    () => {},
  );
  worktreeQueues.set(key, settled);
  try {
    return await next;
  } finally {
    if (worktreeQueues.get(key) === settled) worktreeQueues.delete(key);
  }
}
