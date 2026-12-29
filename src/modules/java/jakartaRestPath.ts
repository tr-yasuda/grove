const VARIABLE = /\{[ \t]*([A-Za-z0-9_][A-Za-z0-9_.-]*)[ \t]*\}/g;
const INVALID_LITERAL = /[{\\};\p{Cc}\p{Cs}\uFEFF]/u;
const ENCODED_SEPARATOR = /%(?:2f|5c|3b)/i;
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

function relativePath(path: string) {
  return path && (path.startsWith("/") ? path : `/${path}`);
}

export function jakartaRestPath(classPath: string, methodPath: string) {
  const prefix = relativePath(classPath);
  const suffix = relativePath(methodPath);
  const path = suffix ? prefix.replace(/\/$/, "") + suffix : prefix || "/";
  if (path.includes("//")) return undefined;

  const parts = path.split(VARIABLE);
  const variables = new Set<string>();
  let encoded = "";
  let segmentHasVariable = false;
  for (let index = 0; index < parts.length; index += 2) {
    const literal = parts[index];
    if (INVALID_LITERAL.test(literal)) return undefined;
    // Jakarta REST preserves existing percent escapes in literal URI path text.
    encoded += encodeURI(literal)
      .replace(
        /%25([0-9a-f]{2})/gi,
        (_, hex: string) => `%${hex.toUpperCase()}`,
      )
      .replace(/[?#]/g, encodeURIComponent);
    const variable = parts[index + 1];
    if (variable === undefined) continue;
    // The runtime can assign the same characters to multiple variables in one segment.
    if (literal.includes("/")) segmentHasVariable = false;
    if (segmentHasVariable || variables.has(variable)) return undefined;
    segmentHasVariable = true;
    variables.add(variable);
    encoded += `{${variable}}`;
  }
  if (ENCODED_SEPARATOR.test(encoded) || DOT_SEGMENT.test(encoded))
    return undefined;
  return encoded;
}
