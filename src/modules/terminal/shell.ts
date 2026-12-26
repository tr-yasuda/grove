import { OutputFlow } from "./outputFlow.ts";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import type { IPty } from "node-pty";
import { assertOwner } from "../../git.ts";
import type { Store } from "../../store.ts";

// Allow the native exit callbacks to drain before Electron disposes Node.
// A shell ignoring SIGHUP must not block the application indefinitely.
const SHELL_EXIT_GRACE_MS = 2000;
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
  private sessions = new Map<string, { pty: IPty; flow: OutputFlow }>();
  private closed = false;
  private shutdown?: Promise<void>;
  private store: Store;
  private emit: (id: string, text: string, drainToken?: string) => void;
  constructor(
    store: Store,
    emit: (id: string, text: string, drainToken?: string) => void,
  ) {
    this.store = store;
    this.emit = emit;
  }
  async attach(
    id: string,
    cols: number,
    rows: number,
    resizeOnly = false,
    consumer?: string,
  ) {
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
    if (attached) {
      attached.pty.resize(cols, rows);
      if (!resizeOnly) attached.flow.reconnect(consumer);
      return;
    }
    if (resizeOnly) throw Error("ターミナルを開き直してください。");
    const { cwd, repo } = this.store.get(id);
    await assertOwner(cwd, repo);
    const { default: pty } = await import("node-pty");
    if (this.closed) throw Error("ターミナルは終了しました。");
    const existing = this.sessions.get(id);
    if (existing) {
      existing.pty.resize(cols, rows);
      existing.flow.reconnect(consumer);
      return;
    }
    const fallback = process.platform === "darwin" ? "/bin/zsh" : "/bin/sh";
    const shell = pty.spawn(
      process.platform === "win32"
        ? "powershell.exe"
        : process.env.SHELL || fallback,
      [],
      {
        cwd,
        cols,
        rows,
        name: "xterm-256color",
        env: terminalEnvironment(cwd),
      },
    );
    const flow = new OutputFlow(shell, consumer);
    this.sessions.set(id, { pty: shell, flow });
    shell.onData((data) => {
      if (!this.closed) this.emit(id, data, flow.receive(data));
    });
    shell.onExit(() => {
      this.sessions.delete(id);
      this.emit(
        id,
        "\r\n[シェルが終了しました。ターミナルを閉じて開き直すと再起動します。]\r\n",
      );
    });
  }
  acknowledge(id: string, token: string) {
    this.sessions.get(id)?.flow.acknowledge(token);
  }
  input(id: string, text: string) {
    const shell = this.sessions.get(id);
    if (!shell || this.closed) throw Error("ターミナルを開き直してください。");
    if (typeof text !== "string" || text.length > MAX_INPUT_UTF16)
      throw RangeError("無効なターミナル入力です。");
    shell.pty.write(text);
  }
  close() {
    this.closed = true;
    this.shutdown ??= this.stopAll();
    return this.shutdown;
  }
  private async stopAll() {
    const exits = Array.from(
      this.sessions.values(),
      ({ pty }) =>
        new Promise<void>((resolve) => {
          const subscription = pty.onExit(() => {
            clearTimeout(deadline);
            resolve();
          });
          const deadline = setTimeout(() => {
            subscription.dispose();
            resolve();
          }, SHELL_EXIT_GRACE_MS);
          pty.resume();
          pty.kill();
        }),
    );
    await Promise.allSettled(exits);
  }
}
