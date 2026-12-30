import type { WorktreeLocation } from "../editor/location.ts";
import {
  findJavaTypeDeclarations,
  JavaAnalysisOutputLimit,
  JavaAnalysisTimeout,
  JavaUnavailable,
} from "../java/java.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
} from "../java/jpaSources.ts";
import { findJspReference, type JspCursor } from "./referenceNavigation.ts";
import { jspJavaDirectory } from "../java/webappLayout.ts";

type ReadWorktree = <T>(read: (cwd: string) => Promise<T>) => Promise<T>;

export type JspBeanResult =
  | { kind: "found"; location: WorktreeLocation }
  | Exclude<Awaited<ReturnType<typeof findJspReference>>, { kind: "found" }>
  | {
      kind:
        | "missing"
        | "ambiguous"
        | "incomplete"
        | "projectTooLarge"
        | "jdk"
        | "outputLimit"
        | "cancelled";
    };

export async function findJspBean(
  session: string,
  cursor: JspCursor,
  signal: AbortSignal,
  readWorktree: ReadWorktree,
  isArchived: () => boolean,
): Promise<JspBeanResult> {
  const { path, version } = cursor;
  const directory = jspJavaDirectory(path);
  if (!directory) return { kind: "noReference" };
  try {
    const input = await readWorktree(async (cwd) => {
      if (isArchived()) return { kind: "cancelled" } as const;
      const reference = await findJspReference(cwd, cursor, "bean", signal);
      if (reference.kind !== "found") return reference;
      const snapshot = await collectJpaSources(
        cwd,
        { path, directory, mainJavaOnly: true },
        "scopedJava",
        signal,
      );
      if (snapshot.kind !== "sources")
        return {
          kind:
            snapshot.kind === "projectMissingDirectory"
              ? "missing"
              : "projectTooLarge",
        } as const;
      if (snapshot.skipped) return { kind: "incomplete" } as const;
      return { kind: "analyze", reference, sources: snapshot.sources } as const;
    });
    if (input.kind !== "analyze") return input;
    const { reference, sources } = input;
    const declarations = await findJavaTypeDeclarations(sources, signal);
    if (signal.aborted || isArchived()) return { kind: "cancelled" };
    if (declarations.some((unit) => unit === undefined))
      return { kind: "incomplete" };
    const candidates = declarations.flatMap((unit, index) =>
      (unit ?? [])
        .filter(
          ({ binaryName, canonicalName }) =>
            binaryName.includes(".") &&
            (binaryName === reference.value ||
              canonicalName === reference.value),
        )
        .map((declaration) => ({ declaration, file: sources[index] })),
    );
    const match = candidates.find(
      ({ declaration }) =>
        (reference.attribute === "class"
          ? declaration.binaryName
          : declaration.canonicalName) === reference.value,
    );
    if (!match) return { kind: "missing" };
    if (candidates.length !== 1) return { kind: "ambiguous" };
    const { file, declaration } = match;
    return {
      kind: "found",
      location: {
        session,
        path: file.path,
        version: file.version,
        line: declaration.line,
        column: declaration.column,
        sourceFile: { path, version },
        jspConfigVersion: reference.configVersion,
        javaSnapshot: {
          purpose: "jspBean",
          path,
          directory,
          version: javaSourceSnapshotVersion(sources, session),
        },
      },
    };
  } catch (error) {
    if (signal.aborted) return { kind: "cancelled" };
    if (error instanceof JavaUnavailable) return { kind: "jdk" };
    if (error instanceof JavaAnalysisTimeout) return { kind: "timeout" };
    if (error instanceof JavaAnalysisOutputLimit)
      return { kind: "outputLimit" };
    return { kind: "unreadable" };
  }
}
