import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { jobs } from "./jobs.ts";
// Retain only the tail of bursty output between UI updates.
const OUTPUT_TAIL_CHARS = 32768;
const OUTPUT_FLUSH_MS = 300;
const TERMINATION_GRACE_MS = 2000;
const PIPE_DRAIN_GRACE_MS = 2000;
export class LocalJob {
	private child?: ChildProcess;
	private stopped = false;
	private grace?: NodeJS.Timeout;
	private escalated = false;
	private groupGone = false;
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
			const environment = worktreeEnvironment(this.cwd);
			if (job.exe === "pnpm") {
				// Approval covers running the script, not fetching another manager
				// or automatically installing missing dependencies before it runs.
				environment.COREPACK_ENABLE_NETWORK = "0";
				environment.pnpm_config_pm_on_fail = "error";
				environment.pnpm_config_verify_deps_before_run = "error";
				// pnpm 10 and earlier use the npm_config namespace.
				environment.npm_config_manage_package_manager_versions = "false";
			}
			const child = spawn(job.exe, job.args, {
				cwd: this.cwd,
				stdio: ["ignore", "pipe", "pipe"],
				detached: process.platform !== "win32",
				windowsHide: true,
				env: { ...environment, NO_COLOR: "1" },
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
					buffer = (buffer + chunk).slice(-OUTPUT_TAIL_CHARS);
					timer ??= setTimeout(flush, OUTPUT_FLUSH_MS);
				});
			}
			child.once("error", failed);
			let inheritedPipes: NodeJS.Timeout | undefined;
			child.once("exit", () => {
				// A detached grandchild can retain inherited output pipes after
				// the entire job group exits. Never target it through those pipes.
				if (process.platform !== "win32") this.kill(0);
				this.releaseCancelledPipes();
				if (this.stopped) return;
				// A regular job may still have same-group writers after its leader
				// exits. Only detach from orphaned pipes once that group is gone.
				inheritedPipes = setInterval(() => {
					if (this.stopped) return;
					if (process.platform !== "win32") {
						this.kill(0);
						if (!this.groupGone) return;
					}
					clearInterval(inheritedPipes);
					child.stdout.destroy();
					child.stderr.destroy();
				}, PIPE_DRAIN_GRACE_MS).unref();
			});
			child.once("close", (code, signal) => {
				clearInterval(inheritedPipes);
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
	private kill(signal: NodeJS.Signals | 0) {
		const child = this.child;
		if (!child?.pid || this.groupGone) return;
		try {
			if (process.platform === "win32") child.kill(signal);
			else process.kill(-child.pid, signal);
		} catch (error) {
			// Once the group disappears, never signal the recycled identifier.
			if ((error as NodeJS.ErrnoException).code === "ESRCH")
				this.groupGone = true;
		}
	}
	private releaseCancelledPipes() {
		const child = this.child;
		if (!child || !this.escalated) return;
		if (child.exitCode === null && child.signalCode === null) return;
		// Only after escalation and leader exit. The close event is still the
		// sole completion path, including flushing previously received output.
		child.stdout?.destroy();
		child.stderr?.destroy();
	}
	private escalate() {
		if (!this.child || this.escalated) return;
		this.escalated = true;
		this.kill("SIGKILL");
		this.releaseCancelledPipes();
	}
	interrupt() {
		if (this.stopped) return;
		this.stopped = true;
		if (!this.child) return;
		this.kill("SIGTERM");
		this.grace = setTimeout(
			() => this.escalate(),
			TERMINATION_GRACE_MS,
		).unref();
	}
	close() {
		this.stopped = true;
		clearTimeout(this.grace);
		this.escalate();
	}
}
