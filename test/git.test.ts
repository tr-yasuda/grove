import { logger } from "../src/platform/logger.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	chmod,
	link,
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import {
	assertOwner,
	changes,
	content,
	createTree,
	info,
	read,
	root,
	snapshot,
	write,
} from "../src/git.ts";

async function fixture(context: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "grove git-"));
	const cwd = join(dir, "repo");
	const env = process.env.ADE_WORKTREES;
	process.env.ADE_WORKTREES = join(dir, "trees");
	context.onTestFinished(async () => {
		if (env === undefined) delete process.env.ADE_WORKTREES;
		else process.env.ADE_WORKTREES = env;
		await rm(dir, { recursive: true, force: true });
	});
	await mkdir(cwd);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("config", "user.name", "Test");
	git("config", "user.email", "test@example.org");
	git("config", "core.autocrlf", "false");
	git("config", "commit.gpgSign", "false");
	const put = (path: string, value: string) =>
		writeFile(join(cwd, path), value);
	await put(".gitignore", "secret*\n");
	await put("a", "before\n");
	await put("b", "delete me\n");
	await put("c", "rename me\n");
	git("add", "-A");
	git("commit", "-qm", "base");
	return { dir, cwd, git, put };
}

test("worktrees of the same session id are isolated and leave dirty main alone", async (context) => {
	const { cwd, put } = await fixture(context);
	await put("a", "local");
	await mkdir(join(cwd, "sub"));
	assert.equal(await root(join(cwd, "sub")), cwd);
	const [one, two] = await Promise.all([
		createTree(cwd, "id"),
		createTree(cwd, "id"),
	]);
	const first = await info(one);
	const second = await info(two);
	assert.notEqual(first.branch, second.branch);
	assert.equal(first.head, second.head);
	assert.deepEqual(first.trees.sort(), [cwd, one, two].sort());
	assert.ok(first.branches.includes("main"));
	assert.ok(first.branches.includes(second.branch));
	await write(one, "a", "before\n", "one");
	await write(two, "a", "before\n", "two");
	const [v1, v2] = await Promise.all([snapshot(one), snapshot(two)]);
	assert.equal(await content(one, v1, "a"), "one");
	assert.equal(await content(two, v2, "a"), "two");
	assert.equal(await read(cwd, "a"), "local");
	await assert.rejects(createTree(cwd, "../bad"));
});

test("stable A/M/R/D checkpoints also preserve the staging area byte-for-byte", async (context) => {
	const { cwd, git, put } = await fixture(context);
	const base = (await info(cwd)).head;
	await put("a", "staged");
	git("add", "a");
	await put("a", "unstaged");
	await put("secret.key", "sensitive");
	await put("secret.force", "intentionally tracked");
	git("add", "-f", "secret.force");
	await rm(join(cwd, "b"));
	const unusual = "old -> new\t🌲\n.txt";
	await rename(join(cwd, "c"), join(cwd, unusual));
	await put("-*", "literal");
	const index = join(cwd, ".git/index");
	const saved = await readFile(index);
	const [before, duplicate] = await Promise.all([snapshot(cwd), snapshot(cwd)]);
	assert.equal(before, duplicate);
	assert.deepEqual(await readFile(index), saved);
	assert.equal(git("show", ":a"), "staged");
	assert.equal(await content(cwd, before, "a"), "unstaged");
	assert.equal(await content(cwd, before, "b"), "");
	assert.equal(await content(cwd, before, "secret.key"), "");
	assert.equal(await content(cwd, before, "-*"), "literal");
	assert.equal(await content(cwd, before, unusual), "rename me\n");
	assert.deepEqual(await changes(cwd, base, before), [
		{ status: "A", oldPath: "-*", path: "-*" },
		{ status: "M", oldPath: "a", path: "a" },
		{ status: "D", oldPath: "b", path: "b" },
		{ status: "R", oldPath: "c", path: unusual },
		{ status: "A", oldPath: "secret.force", path: "secret.force" },
	]);
	const listing = await info(cwd);
	assert.ok(listing.files.includes(unusual));
	assert.ok(!listing.files.includes("b"));
	assert.ok(!listing.files.includes("secret.key"));
	await put("a", "revised");
	const after = await snapshot(cwd);
	assert.deepEqual(await changes(cwd, before, after), [
		{ status: "M", path: "a", oldPath: "a" },
	]);
	git("gc", "--prune=now");
	assert.equal(await content(cwd, before, "a"), "unstaged");
	assert.equal(await content(cwd, after, "a"), "revised");
	await assert.rejects(changes(cwd, "--stat", before));
	await assert.rejects(content(cwd, before, "../a"));
});

test("editor preserves BOM, executable bit and rejects stale writes and unsafe paths", async (context) => {
	const { cwd, dir, put } = await fixture(context);
	await put("a", "\uFEFFtest\r\n");
	await chmod(join(cwd, "a"), 0o755);
	await write(cwd, "a", "\uFEFFtest\r\n", "new value");
	assert.equal((await stat(join(cwd, "a"))).mode & 0o777, 0o755);
	await assert.rejects(write(cwd, "a", "stale", "overwritten"), /外部で変更/);
	assert.equal(await read(cwd, "a"), "new value");
	await symlink(dir, join(cwd, "escape"));
	await symlink("a", join(cwd, "alias"));
	await link(join(cwd, "b"), join(cwd, "hard"));
	await put("binary", "\0");
	const rev = await snapshot(cwd);
	await assert.rejects(content(cwd, rev, "binary"), /バイナリ/);
	for (const path of [
		"../repo/a",
		join(cwd, "a"),
		".git/config",
		"alias",
		"escape/repo/a",
		"hard",
		"binary",
	]) {
		await assert.rejects(read(cwd, path));
		await assert.rejects(write(cwd, path, "new value", "bad"));
	}
	assert.equal(await read(cwd, "a"), "new value");
});

test("two editor saves based on the same contents cannot both succeed", async (context) => {
	const { cwd } = await fixture(context);
	const [one, two] = await Promise.allSettled([
		write(cwd, "a", "before\n", "one"),
		write(cwd, "a", "before\n", "two"),
	]);
	assert.equal(one.status, "fulfilled");
	assert.equal(two.status, "rejected");
	assert.equal(await read(cwd, "a"), "one");
	await write(cwd, "a", "one", "three");
	assert.equal(await read(cwd, "a"), "three");
});

test("session requires its canonical checkout and repository registration", async (context) => {
	const { dir, cwd } = await fixture(context);
	const other = join(dir, "other");
	const tree = await createTree(cwd, "session");
	await assertOwner(tree, cwd);
	await assert.rejects(assertOwner(cwd, cwd), /属していません/);
	await mkdir(other);
	execFileSync("git", ["init", "-q"], { cwd: other });
	await assert.rejects(assertOwner(other, cwd), /属していません/);
	const alias = join(dir, "alias");
	await symlink(tree, alias);
	await assert.rejects(assertOwner(alias, cwd), /ルートが移動/);
	const clone = join(dir, "clone");
	await mkdir(clone);
	await writeFile(join(clone, ".git"), await readFile(join(tree, ".git")));
	await assert.rejects(assertOwner(clone, cwd), /登録されていません/);
});

test.runIf(process.env.ADE_BENCH === "1")(
	"10k file benchmark",
	{ timeout: 120_000 },
	async (context) => {
		const { cwd, git, put } = await fixture(context);
		for (let i = 0; i < 100; i++) {
			await mkdir(join(cwd, `src${i}`));
			await Promise.all(
				Array.from({ length: 100 }, (_, j) =>
					put(`src${i}/${j}.ts`, `export const value = ${j}\n`),
				),
			);
		}
		git("add", "-A");
		git("commit", "-qm", "large");
		for (let i = 0; i < 4; i++) {
			await put("src0/0.ts", `// changed ${i}\n`);
			const start = performance.now();
			const meta = await info(cwd);
			const listed = performance.now();
			const target = await snapshot(cwd);
			const pinned = performance.now();
			const rows = await changes(cwd, meta.head, target);
			const end = performance.now();
			assert.equal(meta.files.length, 10004);
			assert.equal(rows.length, 1);
			logger.info(
				`info ${Math.round(listed - start)} ms, snapshot ${Math.round(pinned - listed)} ms, changes ${Math.round(end - pinned)} ms`,
			);
		}
	},
);

test("text and class readers share a bounded binary read", async (context) => {
	const { cwd, put } = await fixture(context);
	const { bytecode } = await import("../src/modules/java/java.ts");
	await put("empty", "");
	assert.equal(await read(cwd, "empty"), "");
	const max = 8 * 1024 * 1024;
	await put("Limit.class", "x".repeat(max));
	assert.equal((await read(cwd, "Limit.class")).length, max);
	await put("Limit.class", "x".repeat(max + 1));
	await assert.rejects(read(cwd, "Limit.class"), /8 MiB/);
	await assert.rejects(bytecode(cwd, "Limit.class"), /8 MiB/);
});

test("session branch and diff queries revalidate checkout ownership", async (context) => {
	const { cwd, dir } = await fixture(context);
	const { Service } = await import("../src/service.ts");
	const service = new Service(":memory:", () => {});
	try {
		const s = await service.api.create(cwd, "Branch");
		const api = service.api;
		assert.equal((await api.branch(s.id, "main")).hash, s.base);
		assert.deepEqual(await api.changes(s.id, s.base, s.base), []);
		await rename(s.cwd, join(dir, "moved"));
		await mkdir(s.cwd);
		execFileSync("git", ["init", "-q"], { cwd: s.cwd });
		await assert.rejects(api.branch(s.id, "main"), /属していません/);
		await assert.rejects(api.changes(s.id, s.base, s.base), /属していません/);
		await assert.rejects(
			api.diff(s.id, s.base, s.base, "a", "a"),
			/属していません/,
		);
	} finally {
		service.store.db.close();
	}
});

test("a new checkout at a previous session path cannot receive the session's writes", async (context) => {
	const { cwd, git } = await fixture(context);
	const { Service } = await import("../src/service.ts");
	const service = new Service(":memory:", () => {});
	context.onTestFinished(() => service.store.db.close());
	const session = await service.api.create(cwd, "Original");
	git("worktree", "remove", "--", session.cwd);
	git("worktree", "add", "--detach", "--", session.cwd, "HEAD");
	await assert.rejects(
		service.api.write(session.id, "a", "before\n", "wrong checkout"),
		/作業ツリー/,
	);
	assert.equal(await read(session.cwd, "a"), "before\n");
});
test("one linked checkout cannot borrow a sibling's Git registration", async (context) => {
	const { cwd } = await fixture(context);
	const first = await createTree(cwd, "first");
	const second = await createTree(cwd, "second");
	await writeFile(join(first, ".git"), await readFile(join(second, ".git")));
	await assert.rejects(assertOwner(first, cwd), /作業ツリー/);
	await assertOwner(second, cwd);
});
test("legacy linked checkouts remain usable across branch changes", async (context) => {
	const { cwd, git, dir } = await fixture(context);
	const legacy = join(dir, "abcd1234-legacy");
	git("worktree", "add", "--detach", "--", legacy, "HEAD");
	await assertOwner(legacy, cwd);
	const owned = await createTree(cwd, "fresh");
	git("-C", owned, "switch", "-qc", "changed");
	await assertOwner(owned, cwd);
	assert.equal(git("-C", owned, "branch", "--show-current").trim(), "changed");
});

test("worktree administration cannot redirect shared storage to another repository", async (context) => {
	const { cwd, git, dir } = await fixture(context);
	const checkout = await createTree(cwd, "linked");
	const other = join(dir, "other");
	git("init", "-q", other);
	const admin = git("-C", checkout, "rev-parse", "--absolute-git-dir").trim();
	await writeFile(join(admin, "commondir"), `${join(other, ".git")}\n`);
	await assert.rejects(assertOwner(checkout, cwd), /作業ツリー/);
});

test("equivalent worktree paths share the same save and checkpoint queue", async (context) => {
	const { cwd } = await fixture(context);
	const { withWorktreeLock } = await import("../src/modules/git/serialize.ts");
	let release!: () => void;
	const paused = new Promise<void>((resolve) => {
		release = resolve;
	});
	const first = withWorktreeLock(cwd, () => paused);
	let started = false;
	const second = withWorktreeLock(`${cwd}/.`, async () => {
		started = true;
	});
	try {
		await Promise.resolve();
		assert.equal(started, false);
	} finally {
		release();
		await Promise.all([first, second]);
	}
	assert.equal(started, true);
});

test("queued saves recheck ownership when their turn begins", async (context) => {
	const { cwd, git } = await fixture(context);
	const { withWorktreeLock } = await import("../src/modules/git/serialize.ts");
	const tree = await createTree(cwd, "queued");
	let pendingSave!: Promise<void>;
	await withWorktreeLock(tree, async () => {
		pendingSave = write(tree, "a", "before\n", "wrong checkout", cwd);
		git("worktree", "remove", "--", tree);
		git("worktree", "add", "--detach", "--", tree, "HEAD");
	});
	await assert.rejects(pendingSave, /所有情報/);
	assert.equal(await read(tree, "a"), "before\n");
});

test("queued snapshots refuse a replacement worktree before creating private refs", async (context) => {
	const { cwd, git } = await fixture(context);
	const { withWorktreeLock } = await import("../src/modules/git/serialize.ts");
	const tree = await createTree(cwd, "queued-snapshot");
	let pendingSnapshot!: Promise<string>;
	await withWorktreeLock(tree, async () => {
		pendingSnapshot = snapshot(tree, cwd);
		git("worktree", "remove", "--", tree);
		git("worktree", "add", "--detach", "--", tree, "HEAD");
		await writeFile(join(tree, "a"), "unrelated checkout\n");
	});
	await assert.rejects(pendingSnapshot, /所有情報/);
	assert.equal(git("for-each-ref", "refs/ade/checkpoints"), "");
});

test("inspection lists exactly the snapshot paths, including nested Git links and staged ignored files", async (context) => {
	const { cwd } = await fixture(context);
	const checkout = await createTree(cwd, "inspection");
	const { inspectCheckout } = await import("../src/modules/git/checkpoint.ts");
	await rm(join(checkout, "b"));
	await writeFile(join(checkout, "secret tracked"), "kept");
	await writeFile(join(checkout, "secret excluded"), "ignored");
	await writeFile(join(checkout, "new file"), "added");
	execFileSync("git", ["add", "-f", "secret tracked"], { cwd: checkout });
	execFileSync("git", ["clone", "-q", "--local", cwd, "nested"], {
		cwd: checkout,
	});
	const metadata = await inspectCheckout(checkout, cwd);
	const paths = execFileSync(
		"git",
		["ls-tree", "-r", "--name-only", "-z", metadata.rev],
		{ cwd: checkout, encoding: "utf8" },
	)
		.split("\0")
		.filter(Boolean);
	assert.deepEqual(metadata.files.toSorted(), paths.toSorted());
	assert.ok(paths.includes("secret tracked"));
	assert.ok(!paths.includes("secret excluded"));
	assert.ok(!paths.includes("b"));
	assert.ok(paths.includes("nested"));
});

test("checkout metadata follows branch renames and detached HEAD in a distinct linked worktree", async (context) => {
	const { cwd, git, dir } = await fixture(context);
	const initialHead = git("rev-parse", "HEAD").trim();
	const path = join(
		dir,
		process.platform === "win32" ? "worktree 🌲" : "worktree 🌲\nHEAD bogus\t",
	);
	git("worktree", "add", "-q", "-b", "review", "--", path, "HEAD");
	git("-C", path, "branch", "-m", "review/renamed");
	git("-C", path, "commit", "-q", "--allow-empty", "-m", "linked only");
	const linked = await info(path);
	assert.equal(linked.branch, "review/renamed");
	assert.notEqual(linked.head, initialHead);
	assert.equal(linked.head, git("-C", path, "rev-parse", "HEAD").trim());
	assert.ok(linked.trees.includes(path));
	assert.equal((await info(cwd)).branch, "main");
	await mkdir(join(path, "sub"));
	const subdir = await info(join(path, "sub"));
	assert.equal(subdir.head, linked.head);
	assert.equal(subdir.branch, linked.branch);
	git("-C", path, "switch", "-q", "--detach", initialHead);
	const detached = await info(path);
	assert.equal(detached.branch, "(detached)");
	assert.equal(detached.head, initialHead);
});

test("an unborn HEAD cannot become an all-zero session base", async (context) => {
	const { cwd, git } = await fixture(context);
	git("switch", "-q", "--orphan", "unborn");
	await assert.rejects(info(cwd));
});
