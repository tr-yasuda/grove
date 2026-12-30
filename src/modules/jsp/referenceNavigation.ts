import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { editorLines, fileTextVersion } from "../editor/location.ts";
import { read } from "../git/files.ts";
import type { jspReferenceAt } from "./referenceSyntax.ts";
import type { JspReference } from "./referenceAttributes.ts";
import { readJspConfigurationFile } from "./webConfigurationFile.ts";
import { jspWebappRoot } from "../java/webappLayout.ts";

const MAX_JSP_SOURCE_BYTES = 512 * 1024;
const JSP_PARSE_DEADLINE_MS = 5_000;
const workerEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./referenceWorker.ts"
    : "./referenceWorker.js",
  import.meta.url,
);

type DirectiveAt = ReturnType<typeof jspReferenceAt>;
export type JspCursor = {
  path: string;
  version: string;
  line: number;
  column: number;
};

async function parseReference(
  path: string,
  source: string,
  cursor: number,
  descriptor: string | undefined,
  kind: JspReference,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const worker = new Worker(workerEntry, {
    workerData: { path, source, cursor, descriptor, kind },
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

export async function findJspReference(
  cwd: string,
  { path, version, line, column }: JspCursor,
  kind: JspReference,
  signal: AbortSignal,
) {
  const webapp = jspWebappRoot(path);
  if (!/\.jspx?$/.test(path) || !webapp)
    return { kind: "noReference" } as const;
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
      return { kind: "stale" } as const;
    const { value: row } = await editorLines(
      source,
      line,
      undefined,
      signal,
    ).next();
    if (!row || column > row.end - row.start + 1)
      return { kind: "noReference" } as const;

    let descriptor;
    try {
      descriptor = await readJspConfigurationFile(cwd, webapp);
    } catch {
      signal.throwIfAborted();
      return { kind: "unsupportedConfiguration" } as const;
    }
    const reference = await parseReference(
      path.slice(webapp.length),
      source,
      row.start + column - 1,
      descriptor,
      kind,
      signal,
    );
    if (reference.kind !== "found") return reference;
    return {
      ...reference,
      configVersion:
        descriptor === undefined ? null : fileTextVersion(descriptor),
    };
  } catch {
    signal.throwIfAborted();
    return { kind: "unreadable" } as const;
  }
}
