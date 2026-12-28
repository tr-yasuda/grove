import {
  fileTextVersion,
  type WorktreeLocation,
} from "../../editor/location.ts";
import { checked } from "../../git/files.ts";
import { withWorktreeLock } from "../../git/serialize.ts";
import { findJavaFxmlDeclarations } from "../java.ts";
import { scanFxmlControllerSources } from "./controllerSources.ts";
import { readFxmlReferences } from "./document.ts";

type ActionReference = { element: string; id: string | null; name: string } & (
  | { kind: "found"; location: WorktreeLocation }
  | { kind: "ambiguous" | "missing" | "unresolved" }
);

export type FxmlReferences =
  | {
      kind: "references";
      controller: string;
      location: WorktreeLocation;
      actions: ActionReference[];
    }
  | { kind: "ambiguous" | "missing"; controller: string }
  | {
      kind:
        | "syntax"
        | "noController"
        | "tooLarge"
        | "tooManyActions"
        | "incomplete"
        | "projectTooLarge";
    };

export async function resolveFxmlReferences(
  session: string,
  cwd: string,
  path: string,
  source: string,
  signal: AbortSignal,
  verifyOwnership: () => Promise<void>,
): Promise<FxmlReferences> {
  const document = readFxmlReferences(source);
  if (document.kind !== "controller") return document;
  const controller = document.name;
  const snapshot = await withWorktreeLock(cwd, async () => {
    signal.throwIfAborted();
    await verifyOwnership();
    await checked(cwd, path);
    return scanFxmlControllerSources(cwd, controller, signal);
  });
  if (snapshot.kind !== "sources") return snapshot;
  const { sources } = snapshot;
  const parsed = await findJavaFxmlDeclarations(sources, controller, signal);
  await verifyOwnership();
  if (parsed.some((result) => result === undefined))
    return { kind: "incomplete" };
  const matches = parsed.flatMap((result, index) =>
    (result?.declarations ?? []).map((declaration) => ({
      source: sources[index],
      declaration,
    })),
  );
  if (matches.length > 1) return { kind: "ambiguous", controller };
  const match = matches[0];
  if (!match) return { kind: "missing", controller };

  const { declaration } = match;
  const version = match.source.version;
  const fxmlScope = { controller, version: snapshot.version };
  const sourceFile = { path, version: fileTextVersion(source) };
  const location = ({
    line,
    column,
  }: {
    line: number;
    column: number;
  }): WorktreeLocation => ({
    session,
    path: match.source.path,
    version,
    line,
    column,
    sourceFile,
    fxmlScope,
  });
  const packageShadowsJavafx = parsed.some(
    (result) => result?.packageShadowsJavafx,
  );
  const actions = document.actions.map((action): ActionReference => {
    if (packageShadowsJavafx) return { ...action, kind: "unresolved" };
    const candidates = declaration.methods.filter(
      ({ name }) => name === action.name,
    );
    const events = candidates.filter(({ kind }) => kind === "event");
    const uncertain = candidates.some(({ kind }) => kind === "uncertain");
    // FXMLLoader considers event-parameter methods before parameterless methods.
    const eligible = events.length > 0 && !uncertain ? events : candidates;
    if (eligible.length > 1) return { ...action, kind: "ambiguous" };
    const candidate = eligible[0];
    if (!candidate)
      return {
        ...action,
        kind: declaration.inherits ? "unresolved" : "missing",
      };
    if (
      candidate.kind === "uncertain" ||
      (candidate.kind === "parameterless" && declaration.inherits)
    )
      return { ...action, kind: "unresolved" };
    return { ...action, kind: "found", location: location(candidate) };
  });
  return {
    kind: "references",
    controller,
    location: location(declaration),
    actions,
  };
}
