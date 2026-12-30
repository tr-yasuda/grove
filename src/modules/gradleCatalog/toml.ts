import { parse, type TomlTable } from "smol-toml";

export type CatalogPosition = { key: string; line: number; column: number };
type VersionReference =
  | ({ kind: "found" } & CatalogPosition)
  | { kind: "missing" | "ambiguous" | "unsupported"; key: string };
type CatalogDeclaration =
  | { kind: "found"; library: CatalogPosition; version?: VersionReference }
  | {
      kind:
        | "invalidCatalog"
        | "missingLibrary"
        | "ambiguousLibrary"
        | "unsupportedLibrary";
    };

const keyToken = String.raw`(?:[A-Za-z0-9_-]+|'[^']*'|"(?:[^"\\]|\\.)*")`;
const keyPath = String.raw`${keyToken}(?:[ \t]*\.[ \t]*${keyToken})*`;
const header = new RegExp(String.raw`^([ \t]*\[[ \t]*)(${keyPath})[ \t]*\]`);
const assignment = new RegExp(String.raw`^([ \t]*)(${keyPath})[ \t]*=`);

function normalized(key: string) {
  return key.replaceAll(/[_.-]/g, ".");
}

function table(value: unknown): TomlTable | undefined {
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === null || prototype === Object.prototype)
      return value as TomlTable;
  }
}

function libraryAccessorName(key: string, kotlin: boolean) {
  const getterParts = normalized(key).replaceAll(/(^|\.)[a-z]/g, (prefix) =>
    prefix.toUpperCase(),
  );
  if (!kotlin) return getterParts;
  // Kotlin lowers an initial uppercase run in Java synthetic property names:
  // getURLParser() is urlParser, while Groovy uses URLParser.
  return getterParts
    .split(".")
    .map((getter) =>
      getter.replace(/^[A-Z](?:[A-Z]*(?=[A-Z][^A-Z]|$))?/, (prefix) =>
        prefix.toLowerCase(),
      ),
    )
    .join(".");
}

function* keyStarts(source: string) {
  let quote = "";
  let depth = 0;
  let inlineTable = false;
  let inlineKey = false;
  for (const [index, text] of source.split(/\r\n|\r|\n/).entries()) {
    const line = index + 1;
    if (!quote && !depth) yield { line, text, offset: 0, inline: false };
    for (let column = 0; column < text.length; column++) {
      const character = text[column];
      if (
        inlineKey &&
        character !== " " &&
        character !== "\t" &&
        character !== "#"
      ) {
        inlineKey = false;
        if (character !== "}")
          yield {
            line,
            text: text.slice(column),
            offset: column,
            inline: true,
          };
      }
      if (quote) {
        if (quote[0] === '"' && character === "\\") {
          column++;
        } else if (text.startsWith(quote, column)) {
          column += quote.length - 1;
          if (quote.length === 3) {
            if (text[column + 1] === character) column++;
            if (text[column + 1] === character) column++;
          }
          quote = "";
        }
      } else if (character === "#") {
        break;
      } else if (character === '"' || character === "'") {
        quote = text.startsWith(character.repeat(3), column)
          ? character.repeat(3)
          : character;
        column += quote.length - 1;
      } else if (character === "[" || character === "{") {
        if (!depth) {
          inlineTable = character === "{";
          inlineKey = inlineTable;
        }
        depth++;
      } else if (character === "]" || character === "}") {
        depth--;
      } else if (inlineTable && depth === 1 && character === ",") {
        inlineKey = true;
      }
    }
  }
}

function declarationPositions(source: string) {
  const positions = {
    libraries: new Map<string, CatalogPosition>(),
    versions: new Map<string, CatalogPosition>(),
  };
  let section: string[] | undefined = [];
  let inlineArea: "libraries" | "versions" | undefined;
  for (const { text, line, offset, inline } of keyStarts(source)) {
    if (inline && !inlineArea) continue;
    if (!inline) inlineArea = undefined;
    if (!inline && /^[ \t]*\[\[/.test(text)) {
      section = undefined;
      continue;
    }
    const tableKey = inline ? null : header.exec(text);
    const entryKey = tableKey ?? assignment.exec(text);
    if (!entryKey) continue;
    const prefix = entryKey[1]!.length;
    const keys = [...entryKey[2]!.matchAll(new RegExp(keyToken, "g"))].map(
      (token) => ({
        key: token[0].startsWith('"')
          ? String(parse(`key = ${token[0]}`).key)
          : token[0].startsWith("'")
            ? token[0].slice(1, -1)
            : token[0],
        column: offset + prefix + token.index + 1,
      }),
    );
    if (tableKey) section = keys.map(({ key }) => key);
    if (!section) continue;
    const parent = tableKey ? [] : section;
    const area = inline ? inlineArea : (parent[0] ?? keys[0]?.key);
    if (area !== "libraries" && area !== "versions") continue;
    if (!inline && !tableKey && !parent.length && keys.length === 1)
      inlineArea = area;
    const alias = keys[inline ? 0 : 1 - parent.length];
    if (alias && !positions[area].has(alias.key))
      positions[area].set(alias.key, { ...alias, line });
  }
  return positions;
}

function coordinate(value: unknown, parts: number) {
  if (typeof value !== "string") return false;
  const segments = value.split(":");
  return (
    segments.length === parts && segments.every((segment) => segment.trim())
  );
}

function validLibrary(value: unknown) {
  if (typeof value === "string") return coordinate(value, 3);
  const library = table(value);
  return (
    library &&
    (coordinate(library.module, 2) ||
      (!Object.hasOwn(library, "module") &&
        typeof library.group === "string" &&
        !!library.group.trim() &&
        typeof library.name === "string" &&
        !!library.name.trim()))
  );
}

function validVersion(value: unknown) {
  if (typeof value === "string") return !!value.trim();
  const constraint = table(value);
  if (!constraint) return false;
  const terms = Object.entries(constraint);
  return (
    terms.length > 0 &&
    terms.every(([name, term]) => {
      switch (name) {
        case "require":
        case "strictly":
        case "prefer":
          return typeof term === "string";
        case "reject":
          return (
            Array.isArray(term) &&
            term.every((version) => typeof version === "string")
          );
        case "rejectAll":
          return typeof term === "boolean";
        default:
          return false;
      }
    })
  );
}

export function gradleCatalogDeclaration(
  content: string,
  alias: string,
  kotlin = false,
): CatalogDeclaration {
  const text = content.replace(/^\uFEFF/, "");
  let catalog: TomlTable;
  try {
    catalog = parse(text);
  } catch {
    return { kind: "invalidCatalog" };
  }
  const libraries = table(catalog.libraries) ?? {};
  // Groovy preserves property names whose getter suffix starts with two
  // uppercase letters. Ordinary getters accept either case for the initial.
  const accessor = kotlin
    ? alias
    : alias.replaceAll(/(^|\.)[a-z](?![A-Z])/g, (prefix) =>
        prefix.toUpperCase(),
      );
  const [key, collision] = Object.keys(libraries).filter(
    (key) => libraryAccessorName(key, kotlin) === accessor,
  );
  if (!key) return { kind: "missingLibrary" };
  if (collision) return { kind: "ambiguousLibrary" };
  const entry = libraries[key];
  // Gradle reads catalog aliases through TOML paths, so a quoted dot key cannot
  // be treated like a library with a hyphen or underscore in its key.
  if (key.includes(".") || !validLibrary(entry))
    return { kind: "unsupportedLibrary" };
  const positions = declarationPositions(text);
  const library = positions.libraries.get(key);
  if (!library) return { kind: "unsupportedLibrary" };
  const constraint = table(table(entry)?.version);
  if (!constraint || !Object.hasOwn(constraint, "ref"))
    return { kind: "found", library };
  const reference = constraint.ref;
  if (typeof reference !== "string" || !reference)
    return {
      kind: "found",
      library,
      version: { kind: "unsupported", key: "" },
    };
  const versions = table(catalog.versions) ?? {};
  const versionAlias = normalized(reference);
  const [versionKey, versionCollision] = Object.keys(versions).filter(
    (key) => normalized(key) === versionAlias,
  );
  if (versionCollision)
    return {
      kind: "found",
      library,
      version: { kind: "ambiguous", key: reference },
    };
  if (!versionKey)
    return {
      kind: "found",
      library,
      version: { kind: "missing", key: reference },
    };
  const version = positions.versions.get(versionKey);
  if (
    !version ||
    versionKey.includes(".") ||
    !validVersion(versions[versionKey])
  )
    return {
      kind: "found",
      library,
      version: { kind: "unsupported", key: reference },
    };
  return { kind: "found", library, version: { kind: "found", ...version } };
}
