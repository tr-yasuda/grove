import type { Store } from "../../../store.ts";
import { editorLines } from "../../editor/location.ts";
import type { JpaSource } from "../jpaSources.ts";
import { mainJavaSourceNavigation } from "../mainJavaSourceNavigation.ts";
import { scanSpringBeans } from "./parse.ts";

export function springBeanNavigation(store: Store) {
  const { search, cancel, ...lifecycle } = mainJavaSourceNavigation(
    store,
    "springBeans",
    async ({ sources, sourceIndex, offsetWithoutBom, signal, snapshot }) => {
      if (
        offsetWithoutBom < 0 ||
        offsetWithoutBom >
          sources[sourceIndex].content.replace(/^\ufeff/u, "").length
      )
        return { kind: "no-injection" } as const;
      const parsed = await scanSpringBeans(
        sources,
        sourceIndex,
        offsetWithoutBom,
        signal,
      );
      if (parsed.kind !== "matches") return parsed;
      const candidates = await locateDeclarations(
        sources,
        parsed.candidates,
        signal,
      );
      return { ...parsed, candidates, javaSnapshot: snapshot };
    },
  );
  return {
    ...lifecycle,
    api: { springBeanCandidates: search, cancelSpringBeanCandidates: cancel },
  };
}

type Declaration = Extract<
  Awaited<ReturnType<typeof scanSpringBeans>>,
  { kind: "matches" }
>["candidates"][number];

async function locateDeclarations(
  sources: JpaSource[],
  declarations: Declaration[],
  signal: AbortSignal,
) {
  const bySource = new Map<number, Declaration[]>();
  for (const declaration of declarations) {
    const group = bySource.get(declaration.sourceIndex);
    if (group) group.push(declaration);
    else bySource.set(declaration.sourceIndex, [declaration]);
  }
  const locations = [];
  for (const [sourceIndex, group] of bySource) {
    signal.throwIfAborted();
    const { content, path, version } = sources[sourceIndex];
    const bom = content.charCodeAt(0) === 0xfeff ? 1 : 0;
    group.sort((first, second) => first.offset - second.offset);
    let index = 0;
    for await (const row of editorLines(content, 1, undefined, signal)) {
      while (index < group.length && group[index].offset + bom <= row.end) {
        const {
          sourceIndex: _sourceIndex,
          offset,
          ...declaration
        } = group[index++];
        const column = offset + bom - row.start + 1;
        if (column < 1)
          throw Error("Spring Bean の宣言位置を読み取れませんでした。");
        locations.push({
          ...declaration,
          path,
          version,
          line: row.line,
          column,
        });
      }
      if (index === group.length) break;
    }
  }
  return locations;
}
