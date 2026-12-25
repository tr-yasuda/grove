import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { parseFromFilesSync } from "editorconfig";
import { readdir } from "node:fs/promises";
import { read } from "./git.ts";
export type Job = {
	key: string;
	group: string;
	command: string;
	script?: string;
};
type Internal = Job & { exe: string; args: string[] };

export async function indentation(cwd: string, path: string) {
	const dirs = path.split("/").slice(0, -1),
		configs = [];
	for (;;) {
		const file = [...dirs, ".editorconfig"].join("/");
		try {
			const raw = await read(cwd, file);
			configs.push({ name: join(cwd, file), contents: Buffer.from(raw) });
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
		}
		if (!dirs.length) break;
		dirs.pop();
	}
	const props = parseFromFilesSync(join(cwd, path), configs);
	const width =
		props.indent_size === "tab" ? props.tab_width : props.indent_size;
	const style = props.indent_style;
	return {
		tabSize:
			typeof width === "number" &&
			Number.isInteger(width) &&
			width > 0 &&
			width <= 16
				? width
				: undefined,
		insertSpaces:
			style === "space" ? true : style === "tab" ? false : undefined,
	};
}

// Only generated argv may leave this module. A renderer cannot supply a shell command.
async function jobs(cwd: string) {
	const files = new Set(
		(await readdir(cwd, { withFileTypes: true }))
			.filter((f) => f.isFile())
			.map((f) => f.name),
	);
	const list: Internal[] = [];
	function add(group: string, exe: string, args: string[], script?: string) {
		const key = createHash("sha256")
			.update(JSON.stringify([exe, args, script]))
			.digest("hex");
		list.push({
			key,
			group,
			exe,
			args,
			command: [exe, ...args].join(" "),
			script,
		});
	}
	if (files.has("package.json")) {
		const manager = files.has("pnpm-lock.yaml")
			? "pnpm"
			: files.has("yarn.lock")
				? "yarn"
				: files.has("bun.lock")
					? "bun"
					: "npm";
		const text = await read(cwd, "package.json");
		let scripts: unknown;
		try {
			scripts = JSON.parse(text)?.scripts;
		} catch {
			/* Invalid JSON is diagnosed in the editor. */
		}
		if (scripts && typeof scripts === "object")
			for (const [name, script] of Object.entries(scripts)) {
				if (typeof script === "string" && /^[a-zA-Z0-9_][\w.:/-]*$/.test(name))
					add(manager, manager, ["run", name], script);
			}
	}
	const group = (name: string, bin: string, commands: string[]) => {
		for (const cmd of commands) add(name, bin, cmd.split(" "));
	};
	if (files.has("pom.xml"))
		group("Maven", files.has("mvnw") ? "./mvnw" : "mvn", [
			"compile",
			"test",
			"package",
			"verify",
		]);
	if (
		[
			"build.gradle",
			"build.gradle.kts",
			"settings.gradle",
			"settings.gradle.kts",
		].some((f) => files.has(f))
	)
		group("Gradle", files.has("gradlew") ? "./gradlew" : "gradle", [
			"tasks",
			"build",
			"test",
			"check",
		]);
	if (files.has("build.xml"))
		group("Ant", "ant", ["-projecthelp", "compile", "test"]);
	if (files.has("Cargo.toml"))
		group("Cargo", "cargo", ["check", "test", "clippy", "build"]);
	if (files.has("go.mod"))
		group("Go", "go", ["test ./...", "vet ./...", "build ./..."]);
	if (files.has("tsconfig.json") && files.has("package.json"))
		group("TypeScript", "./node_modules/.bin/tsc", ["--noEmit"]);
	if (files.has("Dockerfile")) group("Docker", "docker", ["build ."]);
	if (
		[
			"docker-compose.yml",
			"docker-compose.yaml",
			"compose.yml",
			"compose.yaml",
		].some((f) => files.has(f))
	)
		group("Docker Compose", "docker", [
			"compose config --quiet",
			"compose build",
			"compose ps",
		]);
	if (files.has("pyproject.toml"))
		group("Python", "python3", ["-m pytest", "-m unittest discover"]);
	if (files.has("Makefile")) group("Make", "make", ["all", "test"]);
	if (files.has("CMakeLists.txt"))
		group("CMake", "cmake", ["-S . -B build", "--build build"]);
	return list;
}
export async function availableJobs(cwd: string): Promise<Job[]> {
	return (await jobs(cwd)).map(({ key, group, command, script }) => ({
		key,
		group,
		command,
		script,
	}));
}

export class LocalJob {
	private child?: ChildProcess;
	private stopped = false;
	private grace?: NodeJS.Timeout;
	private escalated = false;
	private cwd: string;
	private key: string;
	private log: (kind: string, text: string) => void;
	constructor(
		cwd: string,
		key: string,
		log: (kind: string, text: string) => void,
	) {
		this.cwd = cwd;
		this.key = key;
		this.log = log;
	}
	async run() {
		const job = (await jobs(this.cwd)).find((j) => j.key === this.key);
		if (!job)
			throw Error("タスクの定義が変更されています。もう一度選択してください。");
		if (this.stopped)
			throw new DOMException("実行を中断しました", "AbortError");
		this.log("command", job.command);
		if (this.stopped)
			throw new DOMException("実行を中断しました", "AbortError");
		return new Promise<void>((resolve, reject) => {
			const child = spawn(job.exe, job.args, {
				cwd: this.cwd,
				stdio: ["ignore", "pipe", "pipe"],
				detached: process.platform !== "win32",
				windowsHide: true,
				env: { ...process.env, NO_COLOR: "1" },
			});
			this.child = child;
			let buffer = "",
				timer: NodeJS.Timeout | undefined;
			// A stream or log failure must not free the session before child.close.
			let failure: Error | undefined;
			const failed = (e: unknown) => {
				failure ??= e instanceof Error ? e : new Error(String(e));
				this.close();
			};
			const flush = () => {
				clearTimeout(timer);
				timer = undefined;
				if (!buffer || failure) return;
				try {
					this.log("output", buffer);
				} catch (e) {
					failed(e);
				}
				buffer = "";
			};
			for (const pipe of [child.stdout, child.stderr]) {
				pipe.once("error", failed);
				pipe.setEncoding("utf8").on("data", (chunk: string) => {
					buffer = (buffer + chunk).slice(-32768);
					timer ??= setTimeout(flush, 300);
				});
			}
			child.once("error", failed);
			child.once("close", (code, signal) => {
				clearTimeout(this.grace);
				flush();
				// A group leader can exit on TERM while silent workers ignore it.
				// Escalate before clearing the group ID and handing back the turn.
				if (this.stopped) this.escalate();
				this.child = undefined;
				if (failure) reject(failure);
				else if (this.stopped)
					reject(new DOMException("タスクを中断しました", "AbortError"));
				else if (code === 0) {
					try {
						this.log("output", "終了コード 0");
						resolve();
					} catch (e) {
						reject(e);
					}
				} else reject(Error(`タスクが失敗しました（${signal ?? code}）`));
			});
		});
	}
	private kill(signal: NodeJS.Signals) {
		const child = this.child;
		if (!child?.pid) return;
		try {
			if (process.platform === "win32") child.kill(signal);
			else process.kill(-child.pid, signal);
		} catch {
			/* process has exited */
		}
	}
	private escalate() {
		if (!this.child || this.escalated) return;
		this.escalated = true;
		this.kill("SIGKILL");
	}
	interrupt() {
		if (this.stopped) return;
		this.stopped = true;
		if (!this.child) return;
		this.kill("SIGTERM");
		this.grace = setTimeout(() => this.escalate(), 2000).unref();
	}
	close() {
		this.stopped = true;
		clearTimeout(this.grace);
		this.escalate();
	}
}
