import { fork } from "node:child_process";
import { Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { previewSocketHandoff } from "./socketHandoff.ts";

const node = process.argv[2];
if (!process.send || !process.connected || !node || !isAbsolute(node))
  process.exit(1);
const { ELECTRON_RUN_AS_NODE: _runGuardianAsNode, ...workerEnvironment } =
  process.env;

const worker = fork(join(import.meta.dirname, "child.js"), [], {
  cwd: import.meta.dirname,
  execPath: node,
  execArgv: [],
  env: workerEnvironment,
  stdio: ["ignore", "ignore", "ignore", "ipc"],
});
const handoff = previewSocketHandoff(worker);

function stopGroup() {
  handoff.close();
  // 監視役は Grove が detached で起動したグループリーダー。
  // Vite のイベントループが止まっていても、監視役は独立して切断を処理する。
  try {
    process.kill(-process.pid, "SIGKILL");
  } catch {
    worker.kill("SIGKILL");
    process.exit(1);
  }
}

process.once("disconnect", stopGroup);
worker.once("error", stopGroup);
worker.once("disconnect", stopGroup);
worker.once("exit", stopGroup);
process.on("message", (message, handle) => {
  if (handle instanceof Socket) {
    if (message === "preview-connection") handoff.send(handle);
    else handle.destroy();
    return;
  }
  if (!message || typeof message !== "object") return;
  worker.send(message, (error) => {
    if (error) stopGroup();
  });
});
worker.on("message", (message) => {
  if (!message || typeof message !== "object") return;
  process.send?.(message, (error) => {
    if (error) stopGroup();
  });
});
if (!process.connected) stopGroup();
