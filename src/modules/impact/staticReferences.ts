import { parse, type ParserPlugin } from "@babel/parser";
import { scriptModuleCandidates } from "./references.ts";

export const scriptSource = /\.(?:[cm]?[jt]s|[jt]sx)$/;

export type StaticReferences = {
  edges: Map<string, Map<string, number>>;
  unscanned: Set<string>;
  ambiguous: Map<string, Set<string>>;
  coverage: { skipped: number; parseErrors: number; unresolved: number };
};

// Yield to other desktop requests between groups of parsed files.
const FILES_PER_YIELD = 16;

export async function scanStaticReferences(
  files: Set<string>,
  scriptFiles: Set<string>,
  sources: Map<string, string>,
): Promise<StaticReferences> {
  const edges = new Map<string, Map<string, number>>();
  const unscanned = new Set<string>();
  const ambiguous = new Map<string, Set<string>>();
  const coverage = { skipped: 0, parseErrors: 0, unresolved: 0 };
  let filesRead = 0;
  for (const path of scriptFiles) {
    const content = sources.get(path);
    if (content === undefined) {
      coverage.skipped++;
      unscanned.add(path);
      continue;
    }
    const references = staticReferences(path, content, files, scriptFiles);
    if (references) {
      edges.set(path, references.targets);
      coverage.unresolved += references.unresolved;
      if (references.ambiguous.size) ambiguous.set(path, references.ambiguous);
    } else {
      coverage.parseErrors++;
      unscanned.add(path);
    }
    filesRead++;
    if (filesRead % FILES_PER_YIELD === 0)
      await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { edges, unscanned, ambiguous, coverage };
}

function staticReferences(
  path: string,
  content: string,
  files: Set<string>,
  scriptFiles: Set<string>,
) {
  const plugins: ParserPlugin[] = ["decorators-legacy"];
  if (/\.(?:[cm]?ts|tsx)$/.test(path))
    plugins.push(["typescript", { dts: /\.d\.[cm]?ts$/.test(path) }]);
  if (/\.(?:[cm]?js|jsx|tsx)$/.test(path)) plugins.push("jsx");
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(content, {
      sourceType: "unambiguous",
      allowUndeclaredExports: true,
      attachComment: false,
      plugins,
    });
  } catch {
    return;
  }
  const targets = new Map<string, number>();
  const ambiguous = new Set<string>();
  let unresolved = 0;
  for (const declaration of parsed.program.body) {
    if (
      declaration.type !== "ImportDeclaration" &&
      declaration.type !== "ExportAllDeclaration" &&
      declaration.type !== "ExportNamedDeclaration"
    )
      continue;
    const reference = declaration.source?.value;
    if (!reference || !/^\.\.?(?:\/|$)/.test(reference) || !declaration.loc)
      continue;
    const candidates = scriptModuleCandidates(path, reference, "static").filter(
      (candidate) => files.has(candidate),
    );
    const [target] = candidates;
    if (
      candidates.length !== 1 ||
      (scriptSource.test(target) && !scriptFiles.has(target))
    ) {
      unresolved++;
      for (const candidate of candidates)
        if (scriptFiles.has(candidate)) ambiguous.add(candidate);
    } else if (scriptFiles.has(target) && !targets.has(target)) {
      targets.set(target, declaration.loc.start.line);
    }
  }
  return { targets, ambiguous, unresolved };
}
