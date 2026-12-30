import type { Store } from "../../../store.ts";
import { editorLines } from "../../editor/location.ts";
import { mainJavaSourceNavigation } from "../mainJavaSourceNavigation.ts";
import { pointcutReferenceAt } from "./expression.ts";
import { scanSpringPointcuts } from "./parse.ts";

export function springPointcutNavigation(store: Store) {
  const { search, cancel, ...lifecycle } = mainJavaSourceNavigation(
    store,
    "springPointcuts",
    async ({ sources, sourceIndex, offsetWithoutBom, snapshot, signal }) => {
      const analysis = await scanSpringPointcuts(
        sources,
        sourceIndex,
        offsetWithoutBom,
        signal,
      );
      if (analysis.kind !== "expression") return analysis;
      const reference = pointcutReferenceAt(analysis.value, analysis.selected);
      if (!reference) return { kind: "noReference" } as const;
      if (!analysis.annotationVerified)
        return { kind: "annotationUnresolved" } as const;
      const owner = reference.type ?? analysis.owner;
      const candidates = analysis.declarations.filter(
        (declaration) =>
          declaration.owner === owner && declaration.name === reference.method,
      );
      if (candidates.some((declaration) => !declaration.annotationVerified))
        return { kind: "annotationUnresolved" } as const;
      const [candidate] = candidates;
      if (
        candidates.length !== 1 ||
        !candidate.eligible ||
        (owner !== analysis.owner && !candidate.accessible)
      )
        return { kind: "unresolved" } as const;
      const { content, path, version } = sources[candidate.sourceIndex];
      const offset = candidate.start + (content.startsWith("\ufeff") ? 1 : 0);
      for await (const row of editorLines(content, 1, undefined, signal)) {
        if (row.start <= offset && offset <= row.end)
          return {
            kind: "found",
            name: content.startsWith(candidate.name, offset)
              ? candidate.name
              : undefined,
            location: {
              path,
              version,
              line: row.line,
              column: offset - row.start + 1,
              javaSnapshot: snapshot,
            },
          } as const;
      }
      throw Error("ポイントカットの宣言位置を読み取れませんでした。");
    },
  );
  return {
    ...lifecycle,
    api: {
      springPointcutDeclaration: search,
      cancelSpringPointcutDeclaration: cancel,
    },
  };
}
