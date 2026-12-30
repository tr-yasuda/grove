import type { Store } from "../../../store.ts";
import {
  fileTextVersion,
  type WorktreeLocation,
} from "../../editor/location.ts";
import { read } from "../../git/files.ts";
import {
  findJavaTypeDeclarations,
  JavaAnalysisOutputLimit,
  JavaAnalysisTimeout,
  JavaUnavailable,
} from "../java.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  type JavaSourceSnapshot,
} from "../jpaSources.ts";
import {
  MAX_WEB_XML_BYTES,
  readServletMappings,
  type ServletMappings,
} from "./descriptor.ts";
import { servletDescriptorPath, servletJavaDirectory } from "./path.ts";

type ReadWorktree = <T>(
  session: string,
  read: (cwd: string) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

export type JavaClass = { name: string } & (
  | { kind: "found"; location: WorktreeLocation }
  | { kind: "missing" | "ambiguous" }
);
export type JavaResolution =
  | { kind: "resolved"; classes: JavaClass[] }
  | {
      kind:
        | "outsideRoot"
        | "notRequested"
        | "sourceChanged"
        | "incomplete"
        | "projectTooLarge"
        | "jdk"
        | "timeout"
        | "outputLimit"
        | "busy"
        | "cancelled"
        | "failed";
    };

type ServletInspection =
  | Exclude<ServletMappings, { kind: "mappings" }>
  | (Extract<ServletMappings, { kind: "mappings" }> & {
      java?: JavaResolution;
    });

const MAX_ACTIVE_SERVLET_SCANS = 2;

export function servletNavigation(store: Store, readWorktree: ReadWorktree) {
  let closing = false;
  const active = new Map<
    string,
    {
      session: string;
      controller: AbortController;
      result: Promise<JavaResolution>;
    }
  >();

  async function resolveJava(
    session: string,
    path: string,
    source: string,
    directory: string,
    names: string[],
    signal: AbortSignal,
  ): Promise<JavaResolution> {
    const snapshot = await readWorktree(
      session,
      async (cwd) => {
        if ((await read(cwd, path, MAX_WEB_XML_BYTES)) !== source)
          return { kind: "sourceChanged" } as const;
        return collectJpaSources(
          cwd,
          { path, directory, mainJavaOnly: true },
          "scopedJava",
          signal,
        );
      },
      signal,
    );
    if (snapshot.kind === "projectMissingDirectory")
      return {
        kind: "resolved",
        classes: names.map((name) => ({ name, kind: "missing" })),
      };
    if (snapshot.kind !== "sources") return { kind: snapshot.kind };
    if (snapshot.skipped) return { kind: "incomplete" };

    const { sources } = snapshot;
    const declarations = await findJavaTypeDeclarations(sources, signal);
    if (declarations.some((result) => result === undefined))
      return { kind: "incomplete" };
    const archived = await readWorktree(
      session,
      async () => store.get(session).archived,
      signal,
    );
    if (archived || signal.aborted) return { kind: "cancelled" };

    const javaSnapshot: JavaSourceSnapshot = {
      purpose: "servlet",
      path,
      directory,
      version: javaSourceSnapshotVersion(sources, session),
    };
    const sourceFile = { path, version: fileTextVersion(source) };
    const matches = new Map<string, WorktreeLocation[]>(
      names.map((name) => [name, []]),
    );
    for (const [index, unit] of declarations.entries()) {
      const file = sources[index];
      for (const { binaryName, line, column } of unit ?? []) {
        matches.get(binaryName)?.push({
          session,
          path: file.path,
          version: file.version,
          line,
          column,
          sourceFile,
          javaSnapshot,
        });
      }
    }
    return {
      kind: "resolved",
      classes: [...matches].map(([name, locations]) => {
        if (locations.length > 1) return { name, kind: "ambiguous" };
        const location = locations[0];
        return location
          ? { name, kind: "found", location }
          : { name, kind: "missing" };
      }),
    };
  }

  function cancelAll() {
    for (const { controller } of active.values()) controller.abort();
  }

  return {
    cancelAll,
    async shutdown() {
      closing = true;
      cancelAll();
      await Promise.allSettled(
        [...active.values()].map(({ result }) => result),
      );
    },
    api: {
      async servletMappings(
        session: string,
        path: string,
        requestId: string,
        source: string,
        includeJava: boolean,
      ): Promise<ServletInspection> {
        if (!servletDescriptorPath.test(path))
          return { kind: "notWebApp" } as const;
        const document = readServletMappings(source);
        if (document.kind !== "mappings") return document;
        const names = [
          ...new Set(
            document.rows.flatMap(({ servlet }) =>
              servlet.kind === "declared" && servlet.target.kind === "class"
                ? [servlet.target.entry.value]
                : [],
            ),
          ),
        ];
        if (!names.length) return document;
        const directory = servletJavaDirectory(path);
        if (!directory)
          return { ...document, java: { kind: "outsideRoot" } } as const;
        if (!includeJava)
          return { ...document, java: { kind: "notRequested" } } as const;
        if (closing || store.get(session).archived)
          return { ...document, java: { kind: "cancelled" } } as const;
        if (active.size >= MAX_ACTIVE_SERVLET_SCANS || active.has(requestId))
          return { ...document, java: { kind: "busy" } } as const;
        const controller = new AbortController();
        const { signal } = controller;
        const result = resolveJava(
          session,
          path,
          source,
          directory,
          names,
          signal,
        ).catch((error: unknown): JavaResolution => {
          if (signal.aborted) return { kind: "cancelled" };
          if (error instanceof JavaUnavailable) return { kind: "jdk" };
          if (error instanceof JavaAnalysisTimeout) return { kind: "timeout" };
          if (error instanceof JavaAnalysisOutputLimit)
            return { kind: "outputLimit" };
          return { kind: "failed" };
        });
        active.set(requestId, { session, controller, result });
        try {
          return { ...document, java: await result };
        } finally {
          active.delete(requestId);
        }
      },
      cancelServletMappings(session: string, requestId: string) {
        const request = active.get(requestId);
        if (request?.session === session) request.controller.abort();
      },
    },
  };
}
