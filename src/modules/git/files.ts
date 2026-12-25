import { assertOwner } from "./worktrees.ts";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, open, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { withWorktreeLock } from "./serialize.ts";
import { validatePath, text, assertEditorSize } from "./validation.ts";

export async function checked(cwd: string, path: string) {
	validatePath(path);
	if ((await realpath(cwd)) !== resolve(cwd))
		throw new Error("作業ツリーのルートが移動しました。");
	const file = join(resolve(cwd), path);
	const stat = await lstat(file);
	if (!stat.isFile() || stat.nlink !== 1 || (await realpath(file)) !== file) {
		throw new Error(
			"作業ツリー内の通常ファイルのみ編集できます。リンクは編集できません。",
		);
	}
	assertEditorSize(stat.size);
	return { file, stat };
}

// Limit reads to the size of the validated file. Compilers and editors
// may replace or extend files between the directory lookup and open().
export async function readBytes(cwd: string, path: string) {
	const { file, stat } = await checked(cwd, path);
	const fd = await open(
		file,
		constants.O_RDONLY |
			(constants.O_NOFOLLOW ?? 0) |
			(constants.O_NONBLOCK ?? 0),
	);
	const changed = () =>
		Error("ファイルが読み込み中に変更されました。開き直してください。");
	const verify = async () => {
		const current = await fd.stat();
		if (
			!current.isFile() ||
			current.nlink !== 1 ||
			current.dev !== stat.dev ||
			current.ino !== stat.ino ||
			current.size !== stat.size ||
			current.mtimeMs !== stat.mtimeMs ||
			current.ctimeMs !== stat.ctimeMs
		)
			throw changed();
	};
	try {
		await verify();
		const bytes = Buffer.alloc(stat.size);
		let offset = 0;
		while (offset < bytes.length) {
			const { bytesRead } = await fd.read(
				bytes,
				offset,
				bytes.length - offset,
				offset,
			);
			if (bytesRead === 0) throw changed();
			offset += bytesRead;
		}
		await verify();
		return bytes;
	} finally {
		await fd.close();
	}
}

export async function read(cwd: string, path: string) {
	return text(await readBytes(cwd, path));
}

export async function write(
	cwd: string,
	path: string,
	expected: string,
	value: string,
	repository?: string,
) {
	await withWorktreeLock(cwd, async () => {
		// Ownership may have changed while an earlier snapshot occupied the queue.
		if (repository !== undefined) await assertOwner(cwd, repository);
		await save(cwd, path, expected, value);
	});
}

async function save(
	cwd: string,
	path: string,
	expected: string,
	value: string,
) {
	const { file, stat } = await checked(cwd, path);
	await access(file, constants.W_OK);
	const bytes = Buffer.from(value);
	if (text(bytes) !== value)
		throw new Error("UTF-8 として保存できない文字があります。");
	const temp = join(dirname(file), `.ade-${randomUUID()}`);
	const fd = await open(temp, "wx", 0o600);
	try {
		try {
			await fd.writeFile(bytes);
			await fd.chmod(stat.mode & 0o777);
			await fd.sync();
		} finally {
			await fd.close();
		}
		if ((await read(cwd, path)) !== expected) {
			throw new Error(
				"ファイルが外部で変更されました。編集内容をコピーして開き直し、変更を確認してください。",
			);
		}
		await rename(temp, file);
	} finally {
		await rm(temp, { force: true });
	}
}
