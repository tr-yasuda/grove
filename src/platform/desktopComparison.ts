import { isAbsolute, sep } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { readComparisonFiles } from "./readComparisonFiles.ts";

export const MAX_DESKTOP_PATH_BYTES = 4096;

export const desktopAbsolutePath = z
  .string()
  .refine(
    (path) =>
      isAbsolute(path) &&
      !path.includes("\0") &&
      Buffer.byteLength(path) <= MAX_DESKTOP_PATH_BYTES,
  );

export function absoluteDesktopPath(path: string, cwd: string) {
  return isAbsolute(path) ? path : `${cwd}${sep}${path}`;
}

export const desktopComparisonRequest = z.strictObject({
  paths: z.union([
    z.tuple([]),
    z.tuple([desktopAbsolutePath, desktopAbsolutePath]),
    z.tuple([desktopAbsolutePath, desktopAbsolutePath, desktopAbsolutePath]),
  ]),
});

export type DesktopComparisonRequest = z.infer<typeof desktopComparisonRequest>;
export type DesktopComparisonTarget =
  | {
      kind: "comparison";
      files: Awaited<ReturnType<typeof readComparisonFiles>>;
    }
  | { kind: "comparison-unavailable" };

export const desktopComparisonUsage = "Usage: grove compare [--] [A B [C]]";

export function parseDesktopComparison(args: string[], cwd: string) {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  if (positionals.some((path) => path === ""))
    throw Error(desktopComparisonUsage);
  return desktopComparisonRequest.parse({
    paths: positionals.map((path) => absoluteDesktopPath(path, cwd)),
  });
}

export async function resolveDesktopComparison(
  request: DesktopComparisonRequest,
): Promise<DesktopComparisonTarget> {
  if (request.paths.length === 0) return { kind: "comparison", files: [] };
  try {
    return {
      kind: "comparison",
      files: await readComparisonFiles(request.paths),
    };
  } catch {
    return { kind: "comparison-unavailable" };
  }
}
