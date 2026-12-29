import { posix } from "node:path";

const MAX_PREFILTER_RULE_BYTES = 64 * 1024;

export function ignoredHelmDirectories(
  contents: Buffer | undefined,
): (chartRelativeDirectory: string) => boolean {
  if (!contents || contents.length > MAX_PREFILTER_RULE_BYTES)
    return () => false;
  const patterns = contents
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .split("\n")
    .map((line) => line.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ""));
  const relativePaths = new Set<string>();
  const directoryNames = new Set<string>();

  // Leave ordered negation and glob matching to the installed Helm version.
  if (!patterns.some((pattern) => pattern.startsWith("!"))) {
    for (const pattern of patterns) {
      if (!/^\/?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\/?$/.test(pattern))
        continue;
      const path = pattern.replace(/^\//, "").replace(/\/$/, "");
      if (pattern.startsWith("/") || path.includes("/"))
        relativePaths.add(path);
      else directoryNames.add(path);
    }
  }
  return (directory) =>
    relativePaths.has(directory) ||
    directoryNames.has(posix.basename(directory));
}
