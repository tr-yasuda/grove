import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { takeCoverage } from "node:v8";

const workerSource = new URL(
  "../../src/modules/vitePreview/child.ts",
  import.meta.url,
);
const builtWorker = new URL("./child.js", workerSource);
const builtWorkerPath = fileURLToPath(builtWorker);

// Vitest runs the TypeScript sources before the desktop build.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === builtWorker.href || specifier === builtWorkerPath)
      return nextResolve(workerSource.href, context);
    return nextResolve(specifier, context);
  },
});
if (process.env.NODE_V8_COVERAGE) {
  // SIGKILL does not flush V8 data. Record the work after a socket arrives
  // and before the guardian terminates its own process group.
  const kill = process.kill;
  process.kill = (pid, signal) => {
    if (pid === -process.pid && signal === "SIGKILL") takeCoverage();
    return kill(pid, signal);
  };
  process.on("message", (message) => {
    if (message === "preview-connection") setImmediate(takeCoverage);
  });
}
