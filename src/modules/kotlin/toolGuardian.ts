import { spawn } from "node:child_process";
import { KOTLIN_TOOL_NOT_FOUND_EXIT } from "./toolProcess.ts";

const [executable, ...args] = process.argv.slice(2);
if (!executable || !process.connected) process.exit(1);

const { ELECTRON_RUN_AS_NODE: _runGuardianAsNode, ...environment } =
  process.env;
const child = spawn(executable, args, { stdio: [0, 1, 2], env: environment });

// The JVM inherits the guardian's process group. IPC reports the parent's
// death even if the JVM is starting up or has stopped reading standard input.
process.once("disconnect", () => process.kill(-process.pid, "SIGKILL"));
child.once("error", (error: NodeJS.ErrnoException) => {
  process.exit(
    error.code === "ENOENT" || error.code === "EACCES"
      ? KOTLIN_TOOL_NOT_FOUND_EXIT
      : 1,
  );
});
child.once("exit", (code) => process.exit(code ?? 1));
