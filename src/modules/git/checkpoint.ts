import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git, gitText } from "./cli.ts";
import { revision } from "./validation.ts";
import { root } from "./worktrees.ts";
import { withWorktreeLock } from "./serialize.ts";

export async function snapshot(cwd: string) {
	return withWorktreeLock(cwd, () => checkpoint(cwd));
}

async function checkpoint(cwd: string) {
	if ((await root(cwd)) !== resolve(cwd))
		throw new Error("作業ツリーのルートが移動しました。");
	const temp = await mkdtemp(join(tmpdir(), "ade-index-"));
	const index = join(temp, "index");
	try {
		// Keep the user's staging area intact. Copying also preserves staged ignored files.
		const current = await gitText(cwd, [
			"rev-parse",
			"--path-format=absolute",
			"--git-path",
			"index",
		]);
		try {
			await copyFile(current, index);
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
			await git(cwd, ["read-tree", "HEAD"], index);
		}
		await git(cwd, ["add", "-A", "--", "."], index);
		const tree = revision(await gitText(cwd, ["write-tree"], index));
		await git(cwd, ["update-ref", `refs/ade/checkpoints/${tree}`, tree], index);
		return tree;
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}
