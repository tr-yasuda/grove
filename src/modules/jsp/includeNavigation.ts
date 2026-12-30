import { once } from "node:events";
import { Worker } from "node:worker_threads";
import {
  editorLines,
  fileTextVersion,
  isTextEditorPath,
} from "../editor/location.ts";
import { read } from "../git/files.ts";
import type { jspIncludeAt } from "./includeDirective.ts";
import { readJspConfigurationFile } from "./webConfigurationFile.ts";
import { jspWebappRoot, resolveJspIncludePath } from "./webappPath.ts";

const MAX_JSP_SOURCE_BYTES = 512 * 1024;
const JSP_PARSE_DEADLINE_MS = 5_000;
const workerEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./includeDirectiveWorker.ts"
    : "./includeDirectiveWorker.js",
  import.meta.url,
);

type DirectiveAt = ReturnType<typeof jspIncludeAt>;
export type JspIncludeResult =
  | {
      kind: "found";
      path: string;
      version: string;
      configVersion: string | null;
    }
  | Exclude<DirectiveAt, { kind: "found" }>
  | {
      kind: "unsupportedPath" | "stale" | "unreadable" | "missing" | "timeout";
    };

async function readDirective(
  path: string,
  source: string,
  cursor: number,
  descriptor: string | undefined,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const worker = new Worker(workerEntry, {
    workerData: { path, source, cursor, descriptor },
  });
  const deadline = AbortSignal.timeout(JSP_PARSE_DEADLINE_MS);
  const waiting = AbortSignal.any([signal, deadline]);
  try {
    return await Promise.race([
      once(worker, "message", { signal: waiting }).then(
        ([reply]) => reply as DirectiveAt,
      ),
      once(worker, "exit", { signal: waiting }).then(
        () => ({ kind: "unreadable" }) as const,
      ),
    ]);
  } catch {
    signal.throwIfAborted();
    return { kind: deadline.aborted ? "timeout" : "unreadable" } as const;
  } finally {
    await worker.terminate();
  }
}

export async function findJspInclude(
  cwd: string,
  path: string,
  version: string,
  line: number,
  column: number,
  signal: AbortSignal,
): Promise<JspIncludeResult> {
  const webapp = jspWebappRoot(path);
  if (!/\.jspx?$/.test(path) || !webapp) return { kind: "noReference" };
  signal.throwIfAborted();
  try {
    const source = await read(cwd, path, MAX_JSP_SOURCE_BYTES).catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return undefined;
        throw error;
      },
    );
    signal.throwIfAborted();
    if (source === undefined || fileTextVersion(source) !== version)
      return { kind: "stale" };
    const { value: row } = await editorLines(
      source,
      line,
      undefined,
      signal,
    ).next();
    if (!row || column > row.end - row.start + 1)
      return { kind: "noReference" };

    let descriptor;
    try {
      descriptor = await readJspConfigurationFile(cwd, webapp);
    } catch {
      signal.throwIfAborted();
      return { kind: "unsupportedConfiguration" };
    }
    const reference = await readDirective(
      path.slice(webapp.length),
      source,
      row.start + column - 1,
      descriptor,
      signal,
    );
    if (reference.kind !== "found") return reference;
    const destination = resolveJspIncludePath(path, reference.value);
    if (!destination || !isTextEditorPath(destination) || destination === path)
      return { kind: "unsupportedPath" };
    const content = await read(cwd, destination);
    signal.throwIfAborted();
    return {
      kind: "found",
      path: destination,
      version: fileTextVersion(content),
      configVersion:
        descriptor === undefined ? null : fileTextVersion(descriptor),
    };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { kind: "missing" };
    return { kind: "unreadable" };
  }
}
