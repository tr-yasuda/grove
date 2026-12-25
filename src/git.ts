import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
	access,
	copyFile,
	lstat,
	mkdir,
	mkdtemp,
	open,
	realpath,
	rename,
	rm,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const maxText = 8 * 1024 * 1024;

// Preserve the BOM and reject malformed input rather than corrupting it on save.
function utf8(data: Buffer) {
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
		data,
	);
}
function text(data: Buffer) {
	if (data.length > maxText)
		throw new Error("8 MiB を超えるファイルはエディターで開けません。");
	if (data.includes(0)) throw new Error("バイナリファイルは表示できません。");
	return utf8(data);
}

async function git(cwd: string, args: string[], index?: string) {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)),
	);
	env.GIT_TERMINAL_PROMPT = "0";
	env.GIT_OPTIONAL_LOCKS = "0";
	if (index) env.GIT_INDEX_FILE = index;
	const { stdout } = await exec("git", ["--literal-pathspecs", ...args], {
		cwd,
		env,
		encoding: "buffer",
		maxBuffer: 128 * 1024 * 1024,
		timeout: 120000,
	});
	return stdout;
}
async function line(cwd: string, args: string[], index?: string) {
	return utf8(await git(cwd, args, index)).replace(/\n$/, "");
}
function fields(data: Buffer) {
	return utf8(data).split("\0").filter(Boolean);
}
function revision(id: string) {
	if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(id))
		throw new Error("Git オブジェクト ID は省略せずに指定してください。");
	return id;
}
function validatePath(path: string) {
	if (
		isAbsolute(path) ||
		path.includes("\0") ||
		path
			.split("/")
			.some(
				(part) =>
					!part || part === "." || part === ".." || /^\.git$/i.test(part),
			) ||
		(sep === "\\" && (/[\\:]/.test(path) || /[ .](\/|$)/.test(path)))
	) {
		throw new Error("作業ツリー内の相対パスを指定してください。");
	}
}
export async function root(path: string) {
	return realpath(await line(path, ["rev-parse", "--show-toplevel"]));
}

export async function createTree(repo: string, id: string) {
	if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id))
		throw new Error("作業ツリーの ID が無効です。");
	const from = await root(repo);
	const head = revision(await line(from, ["rev-parse", "--verify", "HEAD"]));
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
	const rel = relative(from, parent);
	if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) {
		throw new Error(
			"ADE_WORKTREES にはリポジトリの外にあるディレクトリを指定してください。",
		);
	}
	const cwd = await mkdtemp(join(parent, `${id}-`));
	// Never recursively clean up a checkout on failure. A hook may have written files.
	await git(from, [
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
	const [branch, head, refs, worktrees, cached, missing] = await Promise.all([
		line(cwd, ["branch", "--show-current"]),
		line(cwd, ["rev-parse", "--verify", "HEAD"]),
		line(cwd, [
			"for-each-ref",
			"--format=%(refname:short)",
			"refs/heads",
			"refs/remotes",
		]),
		git(cwd, ["worktree", "list", "--porcelain", "-z"]),
		git(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]),
		git(cwd, ["ls-files", "--deleted", "-z"]),
	]);
	const files = new Set(fields(cached));
	for (const file of fields(missing)) files.delete(file);
	return {
		branch: branch || "(detached)",
		head: revision(head),
		branches: refs.split("\n").filter(Boolean),
		trees: fields(worktrees)
			.filter((s) => s.startsWith("worktree "))
			.map((s) => s.slice(9)),
		files: [...files],
	};
}

// Avoid concurrent saves with the same expected text and including an in-flight
// temporary editor file in a checkpoint. Different worktrees do not block each other.
const pending = new Map<string, Promise<void>>();
async function serialized<T>(cwd: string, operation: () => Promise<T>) {
	const previous = pending.get(cwd) ?? Promise.resolve();
	const next = previous.then(operation);
	const settled = next.then(
		() => {},
		() => {},
	);
	pending.set(cwd, settled);
	try {
		return await next;
	} finally {
		if (pending.get(cwd) === settled) pending.delete(cwd);
	}
}

export async function snapshot(cwd: string) {
	return serialized(cwd, () => checkpoint(cwd));
}

async function checkpoint(cwd: string) {
	if ((await root(cwd)) !== resolve(cwd))
		throw new Error("作業ツリーのルートが移動しました。");
	const temp = await mkdtemp(join(tmpdir(), "ade-index-"));
	const index = join(temp, "index");
	try {
		// Keep the user's staging area intact. Copying also preserves staged ignored files.
		const current = await line(cwd, [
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
		const tree = revision(await line(cwd, ["write-tree"], index));
		await git(cwd, ["update-ref", `refs/ade/checkpoints/${tree}`, tree], index);
		return tree;
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}

export async function changes(cwd: string, base: string, target: string) {
	const parts = fields(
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
	const entry = await line(cwd, ["ls-tree", "-z", revision(rev), "--", path]);
	if (!entry) return "";
	const [, type, hash] = entry.split("\t", 1)[0].split(" ");
	if (type === "tree") return "";
	if (type === "commit") return `Subproject commit ${hash}\n`;
	const id = revision(hash);
	if (Number(await line(cwd, ["cat-file", "-s", id])) > maxText) {
		throw new Error("8 MiB を超えるファイルはエディターで開けません。");
	}
	return text(await git(cwd, ["cat-file", "blob", id]));
}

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
	if (stat.size > maxText)
		throw new Error("8 MiB を超えるファイルはエディターで開けません。");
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
) {
	await serialized(cwd, () => save(cwd, path, expected, value));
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

// Refuse a stale session if the directory was moved or replaced by another checkout.
// Branch and HEAD may have legitimately changed since the last run.
export async function assertOwner(cwd: string, repo: string) {
	const owner = async (path: string) => {
		if ((await root(path)) !== resolve(path))
			throw new Error("作業ツリーのルートが移動しました。");
		return realpath(
			await line(path, [
				"rev-parse",
				"--path-format=absolute",
				"--git-common-dir",
			]),
		);
	};
	const [actual, expected] = await Promise.all([owner(cwd), owner(repo)]);
	if (actual !== expected || resolve(cwd) === resolve(repo)) {
		throw new Error(
			"このセッションの作業ツリーは、選択したリポジトリに属していません。",
		);
	}
	const paths = fields(
		await git(repo, ["worktree", "list", "--porcelain", "-z"]),
	);
	if (!paths.includes(`worktree ${resolve(cwd)}`)) {
		throw new Error("このセッションの作業ツリーが Git に登録されていません。");
	}
}

// Resolve only a listed branch to an immutable object before using it for comparisons.
export async function branchTip(cwd: string, name: string) {
	const refs = await line(cwd, [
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
