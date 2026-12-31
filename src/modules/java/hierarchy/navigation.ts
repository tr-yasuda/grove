import type { Store } from "../../../store.ts";
import { mainJavaSourceSearches } from "../mainJavaSourceNavigation.ts";
import { scanMethodHierarchy } from "./methodScan.ts";
import { scanJavaHierarchy } from "./parse.ts";

export function javaHierarchyNavigation(store: Store) {
  const { searchWith, cancel, ...lifecycle } = mainJavaSourceSearches(
    store,
    "hierarchy",
  );
  return {
    ...lifecycle,
    api: {
      javaHierarchy: searchWith(async (selection) => {
        const { sources, sourceIndex, offsetWithoutBom, signal, snapshot } =
          selection;
        const graph = await scanJavaHierarchy(
          sources,
          sourceIndex,
          offsetWithoutBom,
          signal,
        );
        return graph.kind === "hierarchy"
          ? { ...graph, javaSnapshot: snapshot }
          : graph;
      }),
      javaMethodHierarchy: searchWith(async (selection) => {
        const { sources, sourceIndex, offsetWithoutBom, signal, snapshot } =
          selection;
        const graph = await scanMethodHierarchy(
          sources,
          sourceIndex,
          offsetWithoutBom,
          signal,
        );
        return graph.kind === "methods"
          ? { ...graph, javaSnapshot: snapshot }
          : graph;
      }),
      cancelJavaHierarchy: cancel,
      cancelJavaMethodHierarchy: cancel,
    },
  };
}
