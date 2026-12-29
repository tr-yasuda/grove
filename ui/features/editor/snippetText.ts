const NAME_CHARACTER = "[a-zA-Z0-9_]";
const nameCharacter = new RegExp(NAME_CHARACTER);
const nameSuffix = new RegExp(NAME_CHARACTER + "+$");
const snippetField = /\{\{(0|[1-9][0-9]?(?::([^{}\r\n]*))?)\}\}/g;

export const MAX_SNIPPET_NAME_LENGTH = 32;
export const MAX_SNIPPET_BODY_LENGTH = 16_384;
export const SNIPPET_NAME_PATTERN = new RegExp("^" + NAME_CHARACTER + "+$");

export function hasAllowedSnippetBodyLength(body: string) {
  return body.length > 0 && body.length <= MAX_SNIPPET_BODY_LENGTH;
}

export function snippetPrefixBeforeCursor(line: string, cursorOffset: number) {
  if (nameCharacter.test(line[cursorOffset] ?? "")) return;
  // CSS and other languages include punctuation in Monaco's word range.
  const preceding = line.slice(
    Math.max(0, cursorOffset - MAX_SNIPPET_NAME_LENGTH - 1),
    cursorOffset,
  );
  const prefix = preceding.match(nameSuffix)?.[0];
  if (prefix && prefix.length <= MAX_SNIPPET_NAME_LENGTH) return prefix;
}

// Monaco 0.58 probes for the clipboard when a completion contains
// "$CLIPBOARD" or "${CLIPBOARD", even if the dollar sign is escaped.
// An unresolved empty variable separates those characters without a tab stop.
function escapeSnippetText(text: string) {
  return text.replaceAll(
    /(\$(?=\{?CLIPBOARD))|[\\$}]/g,
    (character, clipboard) =>
      clipboard ? "\\$${GROVE_LITERAL:}" : "\\" + character,
  );
}

export function toMonacoSnippet(body: string) {
  let endOfField = 0;
  let snippet = "";
  for (const field of body.matchAll(snippetField)) {
    snippet += escapeSnippetText(body.slice(endOfField, field.index));
    snippet += "${" + escapeSnippetText(field[1]) + "}";
    endOfField = field.index + field[0].length;
  }
  return snippet + escapeSnippetText(body.slice(endOfField));
}

export function snippetExample(body: string) {
  return body.replaceAll(
    snippetField,
    (_match, _field, initial?: string) => initial ?? "",
  );
}
