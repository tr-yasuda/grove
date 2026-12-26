import type { Api } from "../../../src/service.ts";

export type Usage = Awaited<ReturnType<Api["worktreeUsage"]>>;
export type Scan = {
  generation: number;
  ids: string[];
  results: ReadonlyMap<string, Usage | null | undefined>;
};

// undefined is waiting, null is a failed ownership or status check.
export function beginScan(generation: number, ids: string[]): Scan {
  return {
    generation,
    ids,
    results: new Map(ids.map((id) => [id, undefined])),
  };
}

export function finishScan(
  scan: Scan,
  generation: number,
  id: string,
  usage: Usage | null,
): Scan {
  if (
    scan.generation !== generation ||
    !scan.results.has(id) ||
    scan.results.get(id) !== undefined
  )
    return scan;
  return { ...scan, results: new Map(scan.results).set(id, usage) };
}
