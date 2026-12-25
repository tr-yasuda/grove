import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { nulFields, git, gitText } from "./cli.ts";
import { revision } from "./validation.ts";

export async function root(path: string) {
	return realpath(await gitText(path, ["rev-parse", "--show-toplevel"]));
}

export async function createTree(repo: string, id: string) {
	if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id))
		throw new Error("作業ツリーの ID が無効です。");
	const repoRoot = await root(repo);
	const head = revision(
		await gitText(repoRoot, ["rev-parse", "--verify", "HEAD"]),
	);
	const dir = resolve(
		process.env.ADE_WORKTREES ||
			join(
				process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
				"ade",
				"worktrees",
			),
	);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const parent = await realpath(dir);
	const rel = relative(repoRoot, parent);
	if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) {
		throw new Error(
			"ADE_WORKTREES にはリポジトリの外にあるディレクトリを指定してください。",
		);
	}
	const cwd = await mkdtemp(join(parent, `${id}-`));
	// Never recursively clean up a checkout on failure. A hook may have written files.
	await git(repoRoot, [
		"worktree",
		"add",
		"-b",
		`ade/${relative(parent, cwd)}`,
		"--",
		cwd,
		head,
	]);
	return cwd;
}

export async function info(cwd: string) {
	const [branch, head, refs, worktrees, listedFiles, deletedFiles] =
		await Promise.all([
			gitText(cwd, ["branch", "--show-current"]),
			gitText(cwd, ["rev-parse", "--verify", "HEAD"]),
			gitText(cwd, [
				"for-each-ref",
				"--format=%(refname:short)",
				"refs/heads",
				"refs/remotes",
			]),
			git(cwd, ["worktree", "list", "--porcelain", "-z"]),
			git(cwd, [
				"ls-files",
				"--cached",
				"--others",
				"--exclude-standard",
				"-z",
			]),
			git(cwd, ["ls-files", "--deleted", "-z"]),
		]);
	const files = new Set(nulFields(listedFiles));
	for (const file of nulFields(deletedFiles)) files.delete(file);
	return {
		branch: branch || "(detached)",
		head: revision(head),
		branches: refs.split("\n").filter(Boolean),
		trees: nulFields(worktrees)
			.filter((s) => s.startsWith("worktree "))
			.map((s) => s.slice("worktree ".length)),
		files: [...files],
	};
}

// Refuse a stale session if the directory was moved or replaced by another checkout.
// Branch and HEAD may have legitimately changed since the last run.
export async function assertOwner(cwd: string, repo: string) {
	const commonGitDir = async (path: string) => {
		if ((await root(path)) !== resolve(path))
			throw new Error("作業ツリーのルートが移動しました。");
		return realpath(
			await gitText(path, [
				"rev-parse",
				"--path-format=absolute",
				"--git-common-dir",
			]),
		);
	};
	const [actual, expected] = await Promise.all([
		commonGitDir(cwd),
		commonGitDir(repo),
	]);
	if (actual !== expected || resolve(cwd) === resolve(repo)) {
		throw new Error(
			"このセッションの作業ツリーは、選択したリポジトリに属していません。",
		);
	}
	const paths = nulFields(
		await git(repo, ["worktree", "list", "--porcelain", "-z"]),
	);
	if (!paths.includes(`worktree ${resolve(cwd)}`)) {
		throw new Error("このセッションの作業ツリーが Git に登録されていません。");
	}
}

// Resolve only a listed branch to an immutable object before using it for comparisons.
export async function branchTip(cwd: string, name: string) {
	const refs = await gitText(cwd, [
		"for-each-ref",
		"--format=%(refname:short)%09%(objectname)%09%(subject)",
		"refs/heads",
		"refs/remotes",
	]);
	for (const row of refs.split("\n")) {
		const [label, hash, ...subject] = row.split("\t");
		if (label === name)
			return { hash: revision(hash), subject: subject.join("\t") };
	}
	throw Error("ブランチが見つかりません。");
}
