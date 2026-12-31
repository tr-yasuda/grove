import { markdownLinkTarget } from "../preview/markdownLinkTarget.ts";

// Limit the completion list sent from the Worker, as in Spring Properties.
export const MAX_MARKDOWN_SUGGESTIONS = 60;

function encodePathPart(part: string): string {
  return part.replace(/[^A-Za-z0-9._~-]/gu, (character) => {
    const code = character.charCodeAt(0);
    if (code <= 0x7f)
      return `%${code.toString(16).toUpperCase().padStart(2, "0")}`;
    return /\s/u.test(character) ? encodeURIComponent(character) : character;
  });
}

function pathQueries(prefix: string): string[] {
  const query = prefix.toLowerCase();
  try {
    const decodedQuery = decodeURIComponent(prefix).toLowerCase();
    return decodedQuery === query ? [query] : [query, decodedQuery];
  } catch {
    return [query];
  }
}

export function markdownPathSuggestions(
  currentPath: string,
  files: readonly string[],
  prefix: string,
): { label: string; insertText: string }[] {
  const currentDirectory = currentPath.split("/").slice(0, -1);
  const queries = pathQueries(prefix);
  const writeCurrentDirectory = prefix.startsWith("./");
  const explicitRelative = writeCurrentDirectory || prefix.startsWith("../");
  const onlyDescendants = writeCurrentDirectory && !prefix.startsWith("./../");
  const matches: {
    file: string;
    label: string;
    relativeParts: string[];
    exactMatch: boolean;
  }[] = [];
  for (const file of new Set(files)) {
    if (file === currentPath) continue;
    const fileParts = file.split("/");
    if (fileParts.some((part) => !part || /^(?:\.{1,2}|\.git)$/i.test(part)))
      continue;
    if (/\p{Cs}/u.test(file)) continue;
    let commonDirectoryCount = 0;
    while (
      commonDirectoryCount < currentDirectory.length &&
      commonDirectoryCount < fileParts.length - 1 &&
      currentDirectory[commonDirectoryCount] === fileParts[commonDirectoryCount]
    ) {
      commonDirectoryCount++;
    }
    if (onlyDescendants && commonDirectoryCount < currentDirectory.length)
      continue;
    const relativeParts = [
      ...Array<string>(currentDirectory.length - commonDirectoryCount).fill(
        "..",
      ),
      ...fileParts.slice(commonDirectoryCount),
    ];
    if (writeCurrentDirectory) relativeParts.unshift(".");
    const label = relativeParts.join("/");
    const searchableLabel = label.toLowerCase();
    const isMatch = queries.some((query) =>
      explicitRelative
        ? searchableLabel.startsWith(query)
        : searchableLabel.includes(query),
    );
    if (!isMatch) continue;
    const fileName = fileParts[fileParts.length - 1].toLowerCase();
    const exactMatch = queries.some(
      (query) => query === searchableLabel || query === fileName,
    );
    matches.push({ file, label, relativeParts, exactMatch });
  }
  matches.sort(
    (first, second) =>
      Number(second.exactMatch) - Number(first.exactMatch) ||
      first.relativeParts.length - second.relativeParts.length ||
      first.label.localeCompare(second.label),
  );
  const suggestions: { label: string; insertText: string }[] = [];
  for (const { file, label, relativeParts } of matches) {
    const reference = relativeParts.map(encodePathPart).join("/");
    const insertText =
      markdownLinkTarget(currentPath, reference)?.path === file
        ? reference
        : `./${reference}`;
    if (markdownLinkTarget(currentPath, insertText)?.path !== file) continue;
    suggestions.push({ label, insertText });
    if (suggestions.length === MAX_MARKDOWN_SUGGESTIONS) break;
  }
  return suggestions;
}
