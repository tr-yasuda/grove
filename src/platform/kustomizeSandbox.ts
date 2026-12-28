import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import { Writable } from "node:stream";

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const SANDBOX_PREFIX = "bwrap:";
const RENDER_TIMEOUT_MS = 8_000;

type Program = "kubectl" | "bwrap";
export type KustomizeFile = { path: string; bytes: Buffer };
type RenderResult =
  | { kind: "rendered"; manifest: Buffer }
  | { kind: "unavailable" | "cancelled" | "limited" | "failed" };

async function installedExecutable(program: Program, excluded: string[]) {
  function fromCheckout(path: string) {
    return excluded.some((root) => {
      const fromRoot = relative(root, path);
      return (
        fromRoot !== ".." &&
        !fromRoot.startsWith(".." + sep) &&
        !isAbsolute(fromRoot)
      );
    });
  }
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, program);
    if (fromCheckout(candidate)) continue;
    try {
      const executable = await realpath(candidate);
      if (fromCheckout(executable) || !(await stat(executable)).isFile())
        continue;
      await access(executable, constants.X_OK);
      return executable;
    } catch {
      continue;
    }
  }
}

export async function kustomizeSandbox(excluded: string[]) {
  if (process.platform !== "linux") return;
  const [bubblewrap, kubectl] = await Promise.all([
    installedExecutable("bwrap", excluded),
    installedExecutable("kubectl", excluded),
  ]);
  if (bubblewrap && kubectl) return { bubblewrap, kubectl };
}

export function renderKustomize(
  sandbox: NonNullable<Awaited<ReturnType<typeof kustomizeSandbox>>>,
  files: KustomizeFile[],
  overlay: string,
  signal: AbortSignal,
): Promise<RenderResult> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  const args = [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--ro-bind",
    sandbox.kubectl,
    "/kubectl",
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
    ...files.flatMap(({ path }, index) => [
      "--ro-bind-data",
      String(index + 3),
      "/input/" + path,
    ]),
    "--",
    "/kubectl",
    "kustomize",
    "/input/" + overlay,
    "--load-restrictor=LoadRestrictionsRootOnly",
  ];
  return new Promise((resolve) => {
    const child = spawn(sandbox.bubblewrap, args, {
      cwd: "/",
      env: {},
      stdio: ["ignore", "pipe", "pipe", ...files.map(() => "pipe" as const)],
    });
    const output: Buffer[] = [];
    let outputBytes = 0;
    let diagnosticPrefix = "";
    let failure: RenderResult | undefined;
    function stop(kind: "cancelled" | "limited") {
      failure ??= { kind };
      child.kill("SIGKILL");
    }
    const cancel = () => stop("cancelled");
    signal.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => stop("limited"), RENDER_TIMEOUT_MS);
    timeout.unref();
    child.stdout?.on("data", (chunk: Buffer) => {
      if (failure) return;
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) stop("limited");
      else output.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      diagnosticPrefix += chunk.toString(
        "ascii",
        0,
        SANDBOX_PREFIX.length - diagnosticPrefix.length,
      );
    });
    child.on("error", () => {
      failure ??= { kind: "unavailable" };
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      resolve(
        failure ??
          (code === 0
            ? { kind: "rendered", manifest: Buffer.concat(output) }
            : {
                kind:
                  diagnosticPrefix === SANDBOX_PREFIX
                    ? "unavailable"
                    : "failed",
              }),
      );
    });
    for (const [index, { bytes }] of files.entries()) {
      const pipe = child.stdio[index + 3];
      if (pipe instanceof Writable) {
        // A rejected mount namespace may exit without consuming every input.
        pipe.on("error", () => {});
        pipe.end(bytes);
      }
    }
  });
}
