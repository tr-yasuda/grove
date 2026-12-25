import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import type { IPty } from "node-pty";
import { assertOwner } from "../../git.ts";
import type { Store } from "../../store.ts";

const MAX_PTY_DIMENSION = 4096;
const MAX_INPUT_UTF16 = 1_048_576;

function terminalEnvironment(cwd: string) {
	const environment = worktreeEnvironment(cwd);
	// node-pty only clears inherited terminal state for its default env.
	if (process.platform !== "win32")
		for (const key of [
			"TMUX",
			"TMUX_PANE",
			"STY",
			"WINDOW",
			"WINDOWID",
			"TERMCAP",
			"COLUMNS",
			"LINES",
		])
			delete environment[key];
	return environment;
}

export class Shells {
	private sessions = new Map<string, IPty>();
	private closed = false;
	private store: Store;
	private emit: (id: string, text: string) => void;
	constructor(store: Store, emit: (id: string, text: string) => void) {
		this.store = store;
		this.emit = emit;
	}
	async attach(id: string, cols: number, rows: number, resizeOnly = false) {
		if (this.closed) throw Error("ターミナルは終了しました。");
		if (
			![cols, rows].every(
				(dimension) =>
					Number.isInteger(dimension) &&
					dimension >= 1 &&
					dimension <= MAX_PTY_DIMENSION,
			)
		)
			throw RangeError("無効なターミナルサイズです。");
		const attached = this.sessions.get(id);
		if (attached) return attached.resize(cols, rows);
		if (resizeOnly) throw Error("ターミナルを開き直してください。");
		const { cwd, repo } = this.store.get(id);
		await assertOwner(cwd, repo);
		const { default: pty } = await import("node-pty");
		if (this.closed) throw Error("ターミナルは終了しました。");
		const existing = this.sessions.get(id);
		if (existing) return existing.resize(cols, rows);
		const shell = pty.spawn(
			process.platform === "win32"
				? "powershell.exe"
				: process.env.SHELL || "/bin/sh",
			[],
			{
				cwd,
				cols,
				rows,
				name: "xterm-256color",
				env: terminalEnvironment(cwd),
			},
		);
		this.sessions.set(id, shell);
		shell.onData((data) => this.emit(id, data));
		shell.onExit(() => {
			this.sessions.delete(id);
			this.emit(
				id,
				"\r\n[シェルが終了しました。ターミナルを閉じて開き直すと再起動します。]\r\n",
			);
		});
	}
	input(id: string, text: string) {
		const shell = this.sessions.get(id);
		if (!shell || this.closed) throw Error("ターミナルを開き直してください。");
		if (typeof text !== "string" || text.length > MAX_INPUT_UTF16)
			throw RangeError("無効なターミナル入力です。");
		shell.write(text);
	}
	close() {
		this.closed = true;
		for (const shell of this.sessions.values()) shell.kill();
	}
}
