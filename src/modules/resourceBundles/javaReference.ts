import { posix } from "node:path";
import { editorLines, fileTextVersion } from "../editor/location.ts";
import { checkedRegularFile, readCheckedBytes } from "../git/files.ts";
import { text } from "../git/validation.ts";
import { inspectJavaBundleLiteral } from "../java/java.ts";
import { MAX_JAVA_BUNDLE_SOURCE_BYTES } from "../java/javaBundleReferenceParser.ts";
import type { JavaBundleReference, JavaBundleSource } from "./contracts.ts";

type ReadWorktree = <T>(
  session: string,
  read: (cwd: string) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

export function javaResourceRoot(path: string) {
  const [sourceRoot, nestedRoot] = path.matchAll(
    /(?:^|\/)src\/(main|test)\/java(?=\/)/g,
  );
  if (!sourceRoot || nestedRoot || !path.endsWith(".java")) return;
  return (
    path.slice(0, sourceRoot.index) +
    sourceRoot[0].replace(/java$/, "resources")
  );
}

export function javaBundlePath(root: string, baseName: string) {
  if (!baseName || /[/\\:\p{Cc}\p{Cs}]/u.test(baseName)) return;
  const names = baseName.split(".");
  if (names.some((name) => !name || /[ .]$/.test(name))) return;
  return `${root}/${names.join("/")}.properties`;
}

export function javaBundleReferenceApi(readWorktree: ReadWorktree) {
  let closing = false;
  let active:
    | {
        session: string;
        requestId: string;
        controller: AbortController;
        result: Promise<JavaBundleReference>;
      }
    | undefined;

  async function find(
    session: string,
    source: JavaBundleSource,
    signal: AbortSignal,
  ): Promise<JavaBundleReference> {
    const { path, version, line, column } = source;
    const resourceRoot = javaResourceRoot(path);
    if (!resourceRoot) return { kind: "layout" };
    const snapshot = await readWorktree(
      session,
      async (cwd) => {
        const entry = await checkedRegularFile(cwd, path);
        if (entry.stat.size > MAX_JAVA_BUNDLE_SOURCE_BYTES)
          return { kind: "limit" } as const;
        const sourceText = text(await readCheckedBytes(entry));
        if (fileTextVersion(sourceText) !== version)
          return { kind: "changed" } as const;
        const { value: row } = await editorLines(sourceText, line).next();
        if (!row || column > row.end - row.start + 1)
          return { kind: "none" } as const;
        return {
          kind: "ready",
          sourceText,
          offset: row.start + column - 1,
        } as const;
      },
      signal,
    );
    if (snapshot.kind !== "ready") return snapshot;
    const reference = await inspectJavaBundleLiteral(
      snapshot.sourceText,
      posix.basename(path),
      snapshot.offset,
      signal,
    );
    if (reference.kind !== "literal") return reference;
    const basePath = javaBundlePath(resourceRoot, reference.baseName);
    if (!basePath) return { kind: "base-name" };
    return { kind: "found", basePath, resourceRoot, key: reference.key };
  }

  return {
    api: {
      javaBundleReference(
        session: string,
        source: JavaBundleSource,
        requestId: string,
      ): Promise<JavaBundleReference> {
        if (closing) return Promise.resolve({ kind: "cancelled" });
        if (active) return Promise.resolve({ kind: "busy" });
        const controller = new AbortController();
        const { signal } = controller;
        const result = find(session, source, signal)
          .then((reply): JavaBundleReference =>
            signal.aborted ? { kind: "cancelled" } : reply,
          )
          .catch((): JavaBundleReference =>
            signal.aborted ? { kind: "cancelled" } : { kind: "unreadable" },
          )
          .finally(() => {
            active = undefined;
          });
        active = { session, requestId, controller, result };
        return result;
      },
      cancelJavaBundleReference(session: string, requestId: string) {
        if (active?.session === session && active.requestId === requestId)
          active.controller.abort();
      },
    },
    cancelAll() {
      active?.controller.abort();
    },
    async shutdown() {
      closing = true;
      active?.controller.abort();
      await active?.result;
    },
  };
}
