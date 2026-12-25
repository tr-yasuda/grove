import { nulFields, git, gitText } from "./cli.ts";
import {
	revision,
	validatePath,
	text,
	assertEditorSize,
} from "./validation.ts";

export async function changes(cwd: string, base: string, target: string) {
	const parts = nulFields(
		await git(cwd, [
			"diff",
			"--name-status",
			"--no-ext-diff",
			"--no-textconv",
			"-M",
			"-z",
			revision(base),
			revision(target),
			"--",
		]),
	);
	const result: { path: string; oldPath: string; status: string }[] = [];
	for (let i = 0; i < parts.length; ) {
		const status = parts[i++].charAt(0);
		const oldPath = parts[i++];
		const path = status === "R" || status === "C" ? parts[i++] : oldPath;
		result.push({ status, path, oldPath });
	}
	return result;
}

export async function content(cwd: string, rev: string, path: string) {
	validatePath(path);
	const entry = await gitText(cwd, [
		"ls-tree",
		"--long",
		"-z",
		revision(rev),
		"--",
		path,
	]);
	if (!entry) return "";
	const [, type, hash, size] = entry.split("\t", 1)[0].split(/ +/);
	if (type === "tree") return "";
	if (type === "commit") return `Subproject commit ${hash}\n`;
	const id = revision(hash);
	if (type !== "blob" || !/^\d+$/.test(size))
		throw new Error("Git オブジェクトのサイズが無効です。");
	assertEditorSize(Number(size));
	return text(await git(cwd, ["cat-file", "blob", id]));
}
