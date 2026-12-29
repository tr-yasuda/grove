import type { Store } from "../../../store.ts";
import { mainJavaSourceNavigation } from "../mainJavaSourceNavigation.ts";
import { scanJavaHierarchy } from "./parse.ts";

export function javaHierarchyNavigation(store: Store) {
  const { search, cancel, ...lifecycle } = mainJavaSourceNavigation(
    store,
    "hierarchy",
    async ({ sources, sourceIndex, offsetWithoutBom, signal, snapshot }) => {
      const graph = await scanJavaHierarchy(
        sources,
        sourceIndex,
        offsetWithoutBom,
        signal,
      );
      return graph.kind === "hierarchy"
        ? { ...graph, javaSnapshot: snapshot }
        : graph;
    },
  );
  return {
    ...lifecycle,
    api: { javaHierarchy: search, cancelJavaHierarchy: cancel },
  };
}
