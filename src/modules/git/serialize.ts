// Avoid concurrent saves with the same expected text and including an in-flight
// temporary editor file in a checkpoint. Different worktrees do not block each other.
const worktreeQueues = new Map<string, Promise<void>>();
export async function withWorktreeLock<T>(
	cwd: string,
	operation: () => Promise<T>,
) {
	const previous = worktreeQueues.get(cwd) ?? Promise.resolve();
	const next = previous.then(operation);
	const settled = next.then(
		() => {},
		() => {},
	);
	worktreeQueues.set(cwd, settled);
	try {
		return await next;
	} finally {
		if (worktreeQueues.get(cwd) === settled) worktreeQueues.delete(cwd);
	}
}
