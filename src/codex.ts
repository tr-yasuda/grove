import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";

export type AgentEvent = {
	kind: string;
	text: string;
	id?: string;
	options?: string[];
};
type RequestId = string | number;
type Question = {
	id: string;
	question: string;
	isSecret?: boolean;
	options?: { label: string; description?: string }[];
};
type Turn = { id: string; status: string; error?: { message: string } };
type Item = {
	id: string;
	type: string;
	text?: string;
	status?: string;
	command?: string;
	exitCode?: number | null;
	aggregatedOutput?: string;
	tool?: string;
	server?: string;
	changes?: { path: string }[];
};
type Params = {
	threadId?: string;
	turnId?: string;
	turn?: Turn;
	item?: Item;
	itemId?: string;
	requestId?: RequestId;
	questions?: Question[];
	permissions?: object;
	availableDecisions?: unknown[];
	delta?: string;
	error?: { message: string };
	message?: string;
};
type Message = {
	id?: RequestId;
	method?: string;
	params?: Params;
	error?: { message: string };
	result?: { thread?: { id: string }; cwd?: string; turn?: Turn };
};
type Prompt = { request: RequestId; respond: (value: string) => void };
const statuses = new Map([
	["inProgress", "実行中"],
	["completed", "完了"],
	["failed", "失敗"],
	["declined", "拒否"],
	["interrupted", "中断"],
]);
function statusText(status?: string) {
	return status && (statuses.get(status) ?? status);
}
const aborted = () =>
	Object.assign(new Error("Codex の実行を中断しました。"), {
		name: "AbortError",
	});

// A process owns exactly one turn. Resuming by thread ID keeps unrelated
// sessions independent and avoids stale requests surviving process restarts.
export class Codex {
	private cwd: string;
	private emit: (event: AgentEvent) => void;
	private saveThread: (id: string) => void;
	private child?: ChildProcessWithoutNullStreams;
	private thread?: string;
	private turn?: string;
	private stopping = false;
	private dispatched = false;
	private onSuccess?: () => void;
	private finish?: (error?: Error) => void;
	private prompts = new Map<string, Prompt>();
	private streaming = new Set<string>();
	private patches = new Map<string, string>();
	private deadline?: NodeJS.Timeout;

	constructor(
		cwd: string,
		emit: (event: AgentEvent) => void,
		saveThread: (id: string) => void,
	) {
		this.cwd = cwd;
		this.emit = emit;
		this.saveThread = saveThread;
	}

	run(
		prompt: string,
		thread?: string,
		hooks?: { prepare: () => Promise<() => void>; success: () => void },
	): Promise<void> {
		this.onSuccess = hooks?.success;
		if (this.stopping) return Promise.reject(aborted());
		if (this.child)
			return Promise.reject(
				new Error("この Codex プロセスはすでに使用されています。"),
			);
		return new Promise((resolve, reject) => {
			const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
				cwd: this.cwd,
				windowsHide: true,
			});
			this.child = child;
			this.finish = (error) => {
				this.finish = undefined;
				clearTimeout(this.deadline);
				this.prompts.clear();
				// EOF gives the server a chance to flush the rollout before exit.
				child.stdin.end();
				if (child.pid && child.exitCode === null && !child.signalCode) {
					const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
					timer.unref();
					child.once("close", () => {
						clearTimeout(timer);
						if (error) reject(error);
						else resolve();
					});
				} else if (error) reject(error);
				else resolve();
			};
			this.deadline = setTimeout(
				() => this.finish?.(new Error("Codex の起動がタイムアウトしました。")),
				90000,
			);
			child.on("error", (err: NodeJS.ErrnoException) =>
				this.finish?.(
					err.code === "ENOENT"
						? new Error(
								"Codex を起動できません。CLI のインストール、PATH、作業ディレクトリを確認してください。",
								{ cause: err },
							)
						: err,
				),
			);
			child.stdin.on("error", (err) => this.finish?.(err));
			child.stdout.on("error", (err) => this.finish?.(err));
			child.stderr.resume();
			child.on("close", (code, signal) =>
				this.finish?.(
					new Error(`Codex が予期せず終了しました（${signal ?? code}）。`),
				),
			);
			createInterface({ input: child.stdout }).on("line", (line) => {
				if (!this.finish) return;
				try {
					const message: Message = JSON.parse(line);
					if (message.method) {
						this.event(message.method, message.params ?? {}, message.id);
					} else if (message.error) {
						throw new Error(`Codex: ${message.error.message}`);
					} else if (message.id === 1) {
						this.send({ method: "initialized" });
						this.send({
							id: 2,
							method: thread ? "thread/resume" : "thread/start",
							params: thread
								? { cwd: this.cwd, threadId: thread, excludeTurns: true }
								: { cwd: this.cwd },
						});
					} else if (message.id === 2) {
						const result = message.result;
						const id = result?.thread?.id;
						if (!id || (thread && thread !== id))
							throw new Error("Codex のスレッド ID が一致しません。");
						if (
							result?.cwd &&
							realpathSync(result.cwd) !== realpathSync(this.cwd)
						)
							throw new Error("Codex の作業ディレクトリが一致しません。");
						if (this.thread) throw Error("スレッド応答が重複しています。");
						this.thread = id;
						// Re-check the checkout after slow thread/start or resume. A process
						// closed while awaiting Git cannot claim notes or send the turn.
						const dispatch = (commit?: () => void) => {
							if (!this.finish || this.stopping) return;
							commit?.();
							this.dispatched = true;
							this.send({
								id: 3,
								method: "turn/start",
								params: {
									threadId: id,
									input: [{ type: "text", text: prompt, text_elements: [] }],
								},
							});
						};
						if (hooks)
							void hooks
								.prepare()
								.then(dispatch)
								.catch((e) =>
									this.finish?.(e instanceof Error ? e : new Error(String(e))),
								);
						else dispatch();
					} else if (message.id === 3) {
						if (!this.dispatched) throw Error("開始前のターン応答です。");
						const turn = message.result?.turn;
						if (!turn?.id)
							throw new Error("Codex からターン ID が返されませんでした。");
						this.started(turn.id);
						if (!this.stopping) clearTimeout(this.deadline);
						if (turn.status !== "inProgress") this.completed(turn);
					}
				} catch (error) {
					this.finish(
						error instanceof Error ? error : new Error(String(error)),
					);
				}
			});
			this.send({
				id: 1,
				method: "initialize",
				params: {
					clientInfo: { name: "grove_ade", version: "0.1.0" },
					capabilities: { experimentalApi: true },
				},
			});
		});
	}

	private send(message: object) {
		if (this.finish) this.child?.stdin.write(`${JSON.stringify(message)}\n`);
	}

	interrupt() {
		if (!this.finish || this.stopping) return;
		if (!this.turn) return this.close();
		this.stopping = true;
		clearTimeout(this.deadline);
		this.deadline = setTimeout(() => this.close(), 10000);
		this.send({
			method: "turn/interrupt",
			id: 4,
			params: { threadId: this.thread, turnId: this.turn },
		});
	}

	close() {
		this.stopping = true;
		this.finish?.(aborted());
	}

	answer(id: string, value: string) {
		const prompt = this.prompts.get(id);
		if (!prompt || this.stopping)
			throw new Error("このリクエストはすでに終了しています。");
		prompt.respond(value);
		this.prompts.delete(id);
	}

	private started(id: string) {
		if (!this.thread || this.turn === id) return;
		if (this.turn) throw new Error("Codex のターン ID が一致しません。");
		this.turn = id;
		this.saveThread(this.thread);
	}

	private completed(turn: Turn) {
		if (turn.status === "completed") {
			this.onSuccess?.();
			this.finish?.();
		} else if (turn.status === "interrupted") this.close();
		else
			this.finish?.(
				new Error(
					turn.error?.message ??
						`Codex の実行に失敗しました（${turn.status}）。`,
				),
			);
	}

	private event(method: string, p: Params, id?: RequestId) {
		if (id !== undefined) {
			if (
				this.dispatched &&
				p.threadId === this.thread &&
				this.thread &&
				(!this.turn || !p.turnId || p.turnId === this.turn) &&
				!this.stopping
			) {
				if (this.request(method, p, id)) return;
			}
			this.send({
				id,
				error: { code: -32601, message: "Unsupported or inactive request" },
			});
			this.emit({
				kind: "warning",
				text: `リクエストを拒否しました（${method}）。`,
			});
			return;
		}
		if (!this.dispatched) return;
		if (p.threadId && p.threadId !== this.thread) return;
		if (this.turn && p.turnId && this.turn !== p.turnId) return;
		if (method === "turn/started" && p.turn && !this.turn)
			this.started(p.turn.id);
		if (method === "turn/completed" && p.turn && this.turn === p.turn.id)
			this.completed(p.turn);
		if (method === "serverRequest/resolved") {
			for (const [key, prompt] of this.prompts) {
				if (prompt.request !== p.requestId) continue;
				this.prompts.delete(key);
				this.emit({
					kind: "resolved",
					id: key,
					text: "Codex がリクエストを終了しました。",
				});
			}
		}
		if (method === "item/agentMessage/delta" && p.delta) {
			if (p.itemId) this.streaming.add(p.itemId);
			this.emit({ kind: "delta", text: p.delta });
		}
		if (method === "item/started" || method === "item/completed") {
			if (p.item) this.item(p.item, method === "item/completed");
		}
		if (method === "error" || method === "warning")
			this.emit({
				kind: "warning",
				text: p.error?.message ?? p.message ?? method,
			});
	}

	private item(item: Item, done: boolean) {
		switch (item.type) {
			case "agentMessage":
				if (done && !this.streaming.delete(item.id) && item.text)
					this.emit({ kind: "delta", text: item.text });
				if (done) this.emit({ kind: "delta", text: "\n\n" });
				break;
			case "commandExecution":
				if (!done)
					this.emit({ kind: "command", text: item.command ?? "コマンド" });
				else {
					const output = item.aggregatedOutput ?? "";
					this.emit({
						kind: "output",
						text: [
							statusText(item.status),
							item.exitCode != null ? `終了コード ${item.exitCode}` : "",
							output.length > 32768 ? `…\n${output.slice(-32768)}` : output,
						]
							.filter(Boolean)
							.join("\n"),
					});
				}
				break;
			case "fileChange":
				if (done) this.patches.delete(item.id);
				else if (item.changes?.length)
					this.patches.set(item.id, JSON.stringify(item.changes, null, 2));
				this.emit({
					kind: "file",
					text: [
						statusText(item.status),
						...(item.changes ?? []).map((change) => change.path),
					].join("\n"),
				});
				break;
			case "mcpToolCall":
			case "dynamicToolCall":
			case "collabAgentToolCall":
			case "webSearch":
				this.emit({
					kind: "tool",
					text: [item.server, item.tool ?? item.type, statusText(item.status)]
						.filter(Boolean)
						.join(" "),
				});
		}
	}

	private request(method: string, p: Params, request: RequestId) {
		const reply = (result: object) => this.send({ id: request, result });
		const ask = (event: AgentEvent, respond: Prompt["respond"]) => {
			const id = randomUUID();
			this.prompts.set(id, { request, respond });
			this.emit({ ...event, id });
		};
		if (method === "item/tool/requestUserInput") {
			const questions = p.questions;
			if (!questions?.length || questions.some((q) => q.isSecret)) return false;
			const answers = new Map<string, { answers: string[] }>();
			const next = (index: number) => {
				const q = questions[index];
				if (!q) return reply({ answers: Object.fromEntries(answers) });
				const text = [
					q.question,
					...(q.options ?? []).map((o) =>
						[o.label, o.description].filter(Boolean).join(" • "),
					),
				].join("\n");
				ask({ kind: "input", text }, (value) => {
					answers.set(q.id, { answers: [value] });
					next(index + 1);
				});
			};
			next(0);
			return true;
		}
		const permissions = method === "item/permissions/requestApproval";
		if (
			!permissions &&
			method !== "item/fileChange/requestApproval" &&
			method !== "item/commandExecution/requestApproval"
		)
			return false;
		const options = (
			permissions ? ["decline", "accept"] : ["decline", "accept", "cancel"]
		).filter(
			(option) =>
				!p.availableDecisions || p.availableDecisions.includes(option),
		);
		if (!options.length) return false;
		let text = `${method + (permissions ? "（このターンのみ）" : "")}\n${JSON.stringify(p, null, 2)}`;
		if (method === "item/fileChange/requestApproval") {
			const patch = p.itemId ? this.patches.get(p.itemId) : undefined;
			if (patch && patch.length <= 65536) text += `\n${patch}`;
			else {
				text +=
					"\n差分を取得できないか、大きすぎて確認できないため、この変更は許可できません。";
				if (options.includes("accept"))
					options.splice(options.indexOf("accept"), 1);
			}
		}
		if (!options.length) return false;
		ask({ kind: "approval", text, options }, (value) => {
			if (!options.includes(value)) throw new Error("承認の選択肢が無効です。");
			if (permissions) {
				const profile = Object.entries(p.permissions ?? {}).filter(
					([, permission]) => permission != null,
				);
				reply({
					permissions: value === "accept" ? Object.fromEntries(profile) : {},
					scope: "turn",
				});
			} else reply({ decision: value });
		});
		return true;
	}
}
