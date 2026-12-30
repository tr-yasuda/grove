import {
  fileTextVersion,
  type WorktreeLocation,
} from "../../editor/location.ts";
import { checked } from "../../git/files.ts";
import { withWorktreeLock } from "../../git/serialize.ts";
import {
  collectJpaSources,
  faceletsJavaRoot,
  javaSourceSnapshotVersion,
} from "../jpaSources.ts";
import { scanFaceletsBeans } from "./beans.ts";
import { MAX_FACELETS_REFERENCES, readFaceletsValues } from "./document.ts";

// Allow a class, getter and setter for each supported expression.
const MAX_LISTED_DECLARATIONS = MAX_FACELETS_REFERENCES * 3;
const MAX_LISTED_DECLARATION_BYTES = 2 * 1024 * 1024;

export async function resolveFaceletsReferences(
  session: string,
  cwd: string,
  path: string,
  source: string,
  signal: AbortSignal,
  verifyOwner: () => Promise<void>,
) {
  const directory = faceletsJavaRoot(path);
  if (!directory) return { kind: "outsideRoot" } as const;
  const document = readFaceletsValues(source);
  if (document.kind !== "values") return document;
  if (document.references.length === 0)
    return { kind: "noReferences" } as const;
  const snapshot = await withWorktreeLock(cwd, async () => {
    signal.throwIfAborted();
    await verifyOwner();
    await checked(cwd, path);
    return collectJpaSources(
      cwd,
      { path, directory, mainJavaOnly: true },
      "scopedJava",
      signal,
    );
  });
  if (snapshot.kind !== "sources") return snapshot;
  if (snapshot.skipped) return { kind: "incomplete" } as const;
  const parsed = await scanFaceletsBeans(
    snapshot.sources,
    document.references,
    signal,
  );
  await verifyOwner();
  if (parsed.kind !== "declarations") return parsed;
  const version = javaSourceSnapshotVersion(snapshot.sources, session);
  const sourceFile = { path, version: fileTextVersion(source) };
  const declarationsByName = new Map<string, (typeof parsed.beans)[number][]>();
  for (const declaration of parsed.beans) {
    const declarations = declarationsByName.get(declaration.bean);
    if (declarations) declarations.push(declaration);
    else declarationsByName.set(declaration.bean, [declaration]);
  }

  let remainingDeclarations = MAX_LISTED_DECLARATIONS;
  let remainingBytes = MAX_LISTED_DECLARATION_BYTES;
  const references = [];
  for (const reference of document.references) {
    const beans = [];
    for (const declaration of declarationsByName.get(reference.bean) ?? []) {
      const methods = declaration.methods.filter(
        ({ property, kind }) =>
          property === reference.property &&
          (reference.writable || kind === "getter"),
      );
      remainingDeclarations -= 1 + methods.length;
      if (remainingDeclarations < 0)
        return { kind: "tooManyDeclarations" } as const;

      const file = declaration.source;
      const location = ({
        line,
        column,
      }: {
        line: number;
        column: number;
      }): WorktreeLocation => ({
        session,
        path: file.path,
        version: file.version,
        line,
        column,
        sourceFile,
        javaSnapshot: {
          path: file.path,
          directory,
          version,
          purpose: "facelets",
        },
      });
      const bean = {
        name: declaration.name,
        location: location(declaration),
        getters: methods
          .filter(({ kind }) => kind === "getter")
          .map((method) => ({ name: method.name, location: location(method) })),
        setters: methods
          .filter(({ kind }) => kind === "setter")
          .map((method) => ({ name: method.name, location: location(method) })),
      };
      remainingBytes -= Buffer.byteLength(JSON.stringify(bean));
      if (remainingBytes < 0) return { kind: "tooManyDeclarations" } as const;
      beans.push(bean);
    }
    references.push({ ...reference, beans });
  }
  return { kind: "references", references } as const;
}
