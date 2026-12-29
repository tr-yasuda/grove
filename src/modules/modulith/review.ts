import { replacementRefsPresent } from "../git/cherryPick.ts";
import { fileTextVersion } from "../editor/location.ts";
import {
  checkedRegularFile,
  readCheckedBytes,
  sameVersion,
} from "../git/files.ts";
import { text } from "../git/validation.ts";
import { snapshotFile } from "../git/diff.ts";
import { javaSpringModulithSources } from "../java/java.ts";
import {
  PACKAGE_INFO_MAX_BYTES,
  type Declaration,
  type DeclarationChange,
  type SpringModulithComparison,
  type SpringModulithResult,
  type SpringModulithSelection,
  type SpringModulithSource,
} from "./contract.ts";
import { readInputs } from "./inputs.ts";

type QueuedRead = <T>(
  session: string,
  read: (cwd: string) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

function lineAt(content: string, start: number) {
  return content.slice(0, start).split(/\r\n?|\n/).length;
}

async function compareDeclarations(
  input: Extract<Awaited<ReturnType<typeof readInputs>>, { kind: "inputs" }>,
  signal: AbortSignal,
): Promise<SpringModulithResult> {
  const { files, issues, changedPaths } = input;
  const parsed = await javaSpringModulithSources(files, signal);
  if (parsed.kind !== "parsed") return parsed;
  const declarations = {
    base: new Map<string, Declaration[]>(),
    target: new Map<string, Declaration[]>(),
  };
  for (const [index, { path, side, content }] of files.entries()) {
    const unit = parsed.units[index];
    if (unit.kind !== "declarations") {
      issues.push({ path, side, reason: unit.kind });
      continue;
    }
    const source = content.replace(/^\ufeff/, "");
    const version = fileTextVersion(source);
    declarations[side].set(
      path,
      unit.declarations.map(({ annotation, packageName, start, end }) => ({
        annotation,
        packageName,
        start,
        end,
        line: lineAt(source, start),
        version,
      })),
    );
  }
  const changes: DeclarationChange[] = [];
  const skippedPaths = new Set(
    issues.filter(({ escapedPath }) => !escapedPath).map(({ path }) => path),
  );
  for (const path of changedPaths) {
    if (skippedPaths.has(path)) continue;
    for (const kind of ["applicationModule", "namedInterface"] as const) {
      const before =
        declarations.base
          .get(path)
          ?.find((item) => item.annotation.kind === kind) ?? null;
      const after =
        declarations.target
          .get(path)
          ?.find((item) => item.annotation.kind === kind) ?? null;
      if (!before && !after) continue;
      if (
        before &&
        after &&
        before.packageName === after.packageName &&
        JSON.stringify(before.annotation) === JSON.stringify(after.annotation)
      )
        continue;
      changes.push({ path, kind, before, after });
    }
  }
  return {
    kind: "compared",
    changes,
    issues: issues.sort((a, b) =>
      a.path === b.path
        ? a.side.localeCompare(b.side)
        : a.path.localeCompare(b.path),
    ),
  };
}

async function matchesSavedSource(cwd: string, path: string, expected: string) {
  const entry = await checkedRegularFile(cwd, path);
  if (entry.stat.size > PACKAGE_INFO_MAX_BYTES) return false;
  const saved = text(await readCheckedBytes(entry)).replace(/^\ufeff/, "");
  const current = await checkedRegularFile(cwd, path);
  return (
    sameVersion(current.stat, entry.stat) &&
    saved.replace(/\r\n/g, "\n") === expected.replace(/\r\n/g, "\n")
  );
}

export async function openModulithDeclaration(
  cwd: string,
  selection: SpringModulithSelection,
): Promise<SpringModulithSource> {
  try {
    if (await replacementRefsPresent(cwd)) return { kind: "replacements" };
    const { revision, path, start, end, version, worktree } = selection;
    const file = await snapshotFile(cwd, revision, path, { localOnly: true });
    const content = file.text.replace(/^\ufeff/, "");
    if (
      !file.exists ||
      file.symlink ||
      end > content.length ||
      Buffer.byteLength(content) > PACKAGE_INFO_MAX_BYTES ||
      fileTextVersion(content) !== version
    )
      return { kind: "unavailable" };
    if (worktree) {
      const unchanged = await matchesSavedSource(cwd, path, content).catch(
        () => false,
      );
      if (!unchanged) return { kind: "stale" };
    }
    if (await replacementRefsPresent(cwd)) return { kind: "replacements" };
    return {
      kind: "source",
      line: lineAt(content, start),
      declaration: content.slice(start, end),
    };
  } catch {
    return { kind: "unavailable" };
  }
}

export function springModulithReview(queuedRead: QueuedRead) {
  type Pending = {
    id: string;
    controller: AbortController;
    result: Promise<SpringModulithResult>;
  };
  const active = new Map<string, Pending>();
  let closing = false;

  async function compare(
    session: string,
    request: SpringModulithComparison,
    signal: AbortSignal,
  ) {
    const input = await queuedRead(
      session,
      (cwd) => readInputs(cwd, request, signal),
      signal,
    );
    if (input.kind !== "inputs") return input;
    const result = await compareDeclarations(input, signal);
    // The checkout may have been replaced while javac was running outside the lock.
    return queuedRead(
      session,
      async (cwd) =>
        (await replacementRefsPresent(cwd, signal))
          ? { kind: "replacements" as const }
          : result,
      signal,
    );
  }

  function cancelAll() {
    for (const { controller } of active.values()) controller.abort();
  }

  return {
    api: {
      async compareSpringModulith(
        session: string,
        request: SpringModulithComparison,
        requestId: string,
      ): Promise<SpringModulithResult> {
        if (closing) return { kind: "unavailable" };
        if (active.has(session)) return { kind: "busy" };
        const controller = new AbortController();
        const result = compare(session, request, controller.signal).catch(
          (): SpringModulithResult => ({
            kind: controller.signal.aborted ? "cancelled" : "unavailable",
          }),
        );
        active.set(session, { id: requestId, controller, result });
        try {
          return await result;
        } finally {
          active.delete(session);
        }
      },
      cancelSpringModulith(session: string, requestId: string) {
        const request = active.get(session);
        if (request?.id === requestId) request.controller.abort();
      },
      springModulithSource(
        session: string,
        selection: SpringModulithSelection,
      ) {
        return queuedRead(session, (cwd) =>
          openModulithDeclaration(cwd, selection),
        );
      },
    },
    cancelAll,
    async shutdown() {
      closing = true;
      cancelAll();
      await Promise.allSettled(
        [...active.values()].map(({ result }) => result),
      );
    },
  };
}
