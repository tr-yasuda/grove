import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ownsLocalInspector as ownsLoopbackListener } from "../../platform/inspectorOwner.ts";
import { confirmProcessGroupExited } from "../../platform/processGroup.ts";
import { nodeSearchPath } from "../nodeRun/target.ts";
import { previewSocketHandoff } from "./socketHandoff.ts";
import { ViteTargetChanged, type VitePreviewTarget } from "./target.ts";

const VITE_STARTUP_TIMEOUT_MS = 20_000;

function childEnvironment(cwd: string) {
  const env: NodeJS.ProcessEnv = {
    PWD: cwd,
    NODE_ENV: "development",
    PATH: nodeSearchPath().join(delimiter),
  };
  for (const name of ["HOME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TZ"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export function startViteTransport(
  target: VitePreviewTarget,
  disconnected: (failure: "exited" | "socketTimeout") => void,
) {
  const browserKey = randomUUID();
  const guardian = fork(
    join(import.meta.dirname, "guardian.js"),
    [target.node],
    {
      cwd: import.meta.dirname,
      execPath: process.execPath,
      execArgv: [],
      detached: true,
      env: {
        ...childEnvironment(import.meta.dirname),
        ELECTRON_RUN_AS_NODE: "1",
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const handoff = previewSocketHandoff(guardian, () =>
    failTransport("socketTimeout"),
  );
  const canceled = new AbortController();
  let closing = false;
  let readyForBrowser = false;
  let signaled = false;
  let close: Promise<void> | undefined;

  // 子が終了してもポートが再利用されないよう、ウィンドウの破棄まで
  // Grove が待ち受けを所有し、子には受付済みのソケットだけを渡す。
  const listener = createServer({ pauseOnConnect: true }, (socket) => {
    if (readyForBrowser && !closing) handoff.send(socket);
    else socket.destroy();
  });

  function killGroup() {
    if (signaled || !guardian.pid) return;
    signaled = true;
    try {
      process.kill(-guardian.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH")
        guardian.kill("SIGKILL");
    }
  }
  const guardianClosed = new Promise<void>((resolve) =>
    guardian.once("close", () => resolve()),
  );
  function failTransport(failure: "exited" | "socketTimeout") {
    if (canceled.signal.aborted) return;
    handoff.close();
    canceled.abort();
    killGroup();
    if (!closing) disconnected(failure);
  }
  function lostChild() {
    failTransport("exited");
  }
  guardian.once("error", lostChild);
  guardian.once("exit", lostChild);
  guardian.once("disconnect", lostChild);

  listener.listen({ host: "127.0.0.1", port: 0, exclusive: true });
  const listening = once(listener, "listening");
  listener.on("error", lostChild);

  const guardianReady = once(guardian, "message", {
    signal: AbortSignal.any([
      canceled.signal,
      AbortSignal.timeout(VITE_STARTUP_TIMEOUT_MS),
    ]),
  });
  const originReady = listening.then(async () => {
    const address = listener.address();
    if (
      !address ||
      typeof address === "string" ||
      address.address !== "127.0.0.1" ||
      !(await ownsLoopbackListener(process.pid, address.port)) ||
      closing ||
      !guardian.connected
    )
      throw Error("Vite の待ち受けを確認できません。");
    guardian.send(
      {
        browserKey,
        cwd: target.cwd,
        identity: target.identity,
        port: address.port,
      },
      (error) => {
        if (error) lostChild();
      },
    );
    return `http://127.0.0.1:${address.port}`;
  });
  const ready = Promise.all([guardianReady, originReady]).then(
    ([[message], origin]) => {
      if (message?.kind === "changed") throw new ViteTargetChanged();
      if (
        message?.kind !== "ready" ||
        typeof message.base !== "string" ||
        typeof message.root !== "string" ||
        !isAbsolute(message.root) ||
        closing ||
        !guardian.connected
      )
        throw Error("Vite の起動を確認できません。");
      const url = new URL(message.base, origin);
      const root = resolve(message.root);
      const fromWorktree = relative(target.cwd, root);
      if (
        fromWorktree === ".." ||
        fromWorktree.startsWith(`..${sep}`) ||
        isAbsolute(fromWorktree) ||
        url.origin !== origin ||
        url.username ||
        url.password
      )
        throw Error("Vite の表示先が作業ツリーの待ち受けと一致しません。");
      readyForBrowser = true;
      return { origin, url: url.href, browserKey, cwd: target.cwd, root };
    },
  );

  return {
    ready,
    async close() {
      if (!close) {
        closing = true;
        canceled.abort();
        handoff.close();
        killGroup();
        close = (async () => {
          await listening.catch(() => undefined);
          // IPC のソケット受領前に子が終了すると、Node の close callback
          // は戻らないことがある。受付停止とグループの終了を別々に確認する。
          if (listener.listening) listener.close();
          await guardianClosed;
        })();
      }
      await close;
      if (guardian.pid && !(await confirmProcessGroupExited(guardian.pid)))
        throw Error("Vite のプロセスグループの終了を確認できませんでした。");
    },
  };
}
