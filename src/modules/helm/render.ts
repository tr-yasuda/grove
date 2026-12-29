import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import type { Writable } from "node:stream";
import type { HelmReviewRequest } from "./contract.ts";
import type { HelmInputFile } from "./inputs.ts";

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_DIAGNOSTIC_BYTES = 1024;
const RENDER_TIMEOUT_MS = 8_000;

async function executable(name: string, excluded: string[]) {
  const withinExcluded = (path: string) =>
    excluded.some((root) => {
      const fromRoot = relative(root, path);
      return (
        fromRoot !== ".." &&
        !fromRoot.startsWith(".." + sep) &&
        !isAbsolute(fromRoot)
      );
    });

  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, name);
    if (withinExcluded(path)) continue;
    try {
      const target = await realpath(path);
      if (withinExcluded(target) || !(await stat(target)).isFile()) continue;
      await access(target, constants.X_OK);
      return target;
    } catch {
      continue;
    }
  }
}

export async function helmSandbox(excluded: string[]) {
  if (process.platform !== "linux") return undefined;
  const [helm, bubblewrap] = await Promise.all([
    executable("helm", excluded),
    executable("bwrap", excluded),
  ]);
  if (helm && bubblewrap) return { helm, bubblewrap };
}

type RenderResult =
  | { kind: "rendered"; manifest: Buffer }
  | {
      kind:
        | "unavailable"
        | "cancelled"
        | "limited"
        | "missingDependencies"
        | "renderFailed";
    };

export function renderHelm(
  { helm, bubblewrap }: NonNullable<Awaited<ReturnType<typeof helmSandbox>>>,
  files: HelmInputFile[],
  request: HelmReviewRequest,
  signal: AbortSignal,
): Promise<RenderResult> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  return new Promise((resolve) => {
    const args = [
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--clearenv",
      "--ro-bind",
      helm,
      "/helm",
      "--tmpfs",
      "/tmp",
      "--setenv",
      "HOME",
      "/tmp",
      "--setenv",
      "KUBECONFIG",
      "/tmp/kubeconfig",
      "--setenv",
      "GOMEMLIMIT",
      "128MiB",
      // Bubblewrap consumes each descriptor into a read-only in-memory file.
      ...files.flatMap(({ path }, index) => [
        "--ro-bind-data",
        String(index + 3),
        path,
      ]),
      "--",
      "/helm",
      "template",
      request.release,
      "/input/chart",
      "--namespace",
      request.namespace,
      "--dry-run=client",
      "--include-crds",
      ...request.values.flatMap((_, index) => [
        "--values",
        `/input/value-${index}.yaml`,
      ]),
    ];
    const child = spawn(bubblewrap, args, {
      cwd: "/",
      env: { LANG: "C.UTF-8" },
      stdio: ["ignore", "pipe", "pipe", ...files.map(() => "pipe" as const)],
    });
    const output: Buffer[] = [];
    const diagnostics: Buffer[] = [];
    let outputBytes = 0;
    let diagnosticBytes = 0;
    let failure: RenderResult | undefined;
    function stop(kind: "cancelled" | "limited") {
      failure ??= { kind };
      child.kill("SIGKILL");
    }
    const cancel = () => stop("cancelled");
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stop("limited"), RENDER_TIMEOUT_MS);
    timer.unref();

    child.stdout?.on("data", (bytes: Buffer) => {
      if (failure) return;
      outputBytes += bytes.length;
      if (outputBytes > MAX_OUTPUT_BYTES) stop("limited");
      else output.push(bytes);
    });
    child.stderr?.on("data", (bytes: Buffer) => {
      const prefix = bytes.subarray(0, MAX_DIAGNOSTIC_BYTES - diagnosticBytes);
      if (prefix.length) {
        diagnostics.push(prefix);
        diagnosticBytes += prefix.length;
      }
    });
    child.on("error", () => {
      failure ??= { kind: "unavailable" };
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (failure) {
        resolve(failure);
        return;
      }
      if (code === 0) {
        resolve({ kind: "rendered", manifest: Buffer.concat(output) });
        return;
      }
      const message = Buffer.concat(diagnostics).toString("utf8");
      if (message.startsWith("bwrap:")) resolve({ kind: "unavailable" });
      else if (
        message.startsWith(
          "Error: An error occurred while checking for chart dependencies.",
        )
      )
        resolve({ kind: "missingDependencies" });
      else resolve({ kind: "renderFailed" });
    });
    files.forEach(({ bytes }, index) => {
      const input = child.stdio[index + 3] as Writable;
      // A rejected sandbox may exit before consuming the input descriptors.
      input.on("error", () => {});
      input.end(bytes);
    });
  });
}
