import { dirname, join, normalize, relative } from "node:path/posix";
import { setImmediate } from "node:timers/promises";
import { fileTextVersion } from "../editor/location.ts";
import { validatePath } from "../git/validation.ts";
import {
  changelogAttributes,
  type Changelog,
  type ChangelogEntry,
} from "./changelog.ts";
import {
  hasUnsafeLiquibasePathCharacters,
  liquibasePathLimit,
  type LiquibaseIdentity,
  type LiquibaseIssue,
  type LiquibaseIssueCode,
  type LiquibaseLocation,
  type LiquibaseRequest,
  type LiquibaseSide,
} from "./contract.ts";
import { LiquibaseInputError } from "./inputs.ts";
import { parseXmlChangelog } from "./xml.ts";
import { parseYamlChangelog } from "./yaml.ts";

// Bound repeated includes separately from distinct input files and result rows.
const MAX_VISITS = 128;
const MAX_CHANGESETS = 400;
const MAX_ISSUES = 80;
const MAX_INCLUDE_DEPTH = 24;
const MAX_METADATA_LENGTH = 256;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
const MAX_PATH_DEPTH = 40;
const includeAttributes = new Set([
  "file",
  "relativeToChangelogFile",
  "context",
  "contextFilter",
  "labels",
  "ignore",
  "errorIfMissing",
  "logicalFilePath",
]);

type Input = (path: string) => Promise<string | undefined>;
type Declaration = LiquibaseIdentity & {
  location: LiquibaseLocation;
  signature: string;
  conditions: string;
  references: string | undefined;
};
export type ChangelogGraph = {
  declarations: Map<string, Declaration>;
  ambiguous: Set<string>;
  issues: LiquibaseIssue[];
  rootMissing: boolean;
  preconditions: string;
};

type Reference = { path: string; line?: number; referenced?: string };

function withinRoot(root: string, path: string) {
  return root === "." || path.startsWith(root + "/");
}
function normalizedReference(
  root: string,
  from: string,
  raw: string,
  local: boolean,
) {
  if (raw.length > liquibasePathLimit) throw new LiquibaseInputError("limit");
  if (
    !raw ||
    hasUnsafeLiquibasePathCharacters(raw) ||
    raw.startsWith("/") ||
    raw.split("/").some((part) => /^\.git$/i.test(part))
  )
    throw new LiquibaseInputError("unsafePath");
  const path = join(local ? dirname(from) : root, raw);
  if (path === ".." || path.startsWith("../") || !withinRoot(root, path))
    throw new LiquibaseInputError("outsideSearchRoot");
  validatePath(path);
  if (
    path.length > liquibasePathLimit ||
    path.split("/").length > MAX_PATH_DEPTH
  )
    throw new LiquibaseInputError("limit");
  return path;
}

function logicalIdentityPath(path: string) {
  return normalize(
    path
      .replace(/^classpath:/, "")
      .replaceAll("\\", "/")
      .replace(/^\/?[a-z]:/i, "")
      .replace(/^\/+/, ""),
  ).replace(/\/$/, "");
}

function conditionVersion(
  inherited: string,
  attributes: ReadonlyMap<string, string>,
) {
  const selected: [string, string][] = [];
  const context = attributes.get("contextFilter") || attributes.get("context");
  if (context) selected.push(["context", context]);
  for (const property of ["labels", "ignore", "objectQuotingStrategy"]) {
    const value = attributes.get(property);
    if (value) selected.push([property, value]);
  }
  // A parent expression can be large and apply to hundreds of declarations.
  return selected.length
    ? fileTextVersion(JSON.stringify([inherited, selected]))
    : inherited;
}

function booleanAttribute(value: string | undefined, fallback: boolean) {
  if (value === undefined) return fallback;
  if (value === "false") return false;
  if (value === "true") return true;
  throw new LiquibaseInputError("syntax");
}

export async function readChangelogGraph(
  side: LiquibaseSide,
  request: LiquibaseRequest,
  read: Input,
  signal: AbortSignal,
): Promise<ChangelogGraph> {
  const { searchRoot, changelog } = request;
  const declarations = new Map<string, Declaration>();
  const ambiguous = new Set<string>();
  const issues: LiquibaseIssue[] = [];
  const inputs = new Map<string, string | undefined>();
  const parsed = new Map<string, Changelog>();
  const preconditions: string[] = [];
  let visits = 0;
  let bytes = 0;
  let rootMissing = false;
  let limited = false;

  function issue(
    kind: LiquibaseIssueCode,
    at: Reference,
    identity?: LiquibaseIdentity,
  ) {
    if (limited) return;
    if (kind === "limit" || issues.length === MAX_ISSUES) {
      limited = true;
      issues.push({ kind: "limit", side, path: at.path, line: at.line });
      return;
    }
    issues.push({ kind, side, ...at, ...(identity && { identity }) });
  }

  function inputProblem(error: unknown, at: Reference) {
    signal.throwIfAborted();
    if (!(error instanceof LiquibaseInputError)) return issue("unreadable", at);
    if (error.kind === "inputChanged") throw error;
    issue(error.kind, at);
  }

  async function input(path: string) {
    if (inputs.has(path)) return inputs.get(path);
    const source = await read(path);
    bytes += source ? Buffer.byteLength(source) : 0;
    if (bytes > MAX_CAPTURE_BYTES) throw new LiquibaseInputError("limit");
    inputs.set(path, source);
    return source;
  }

  async function addDeclaration(
    entry: ChangelogEntry,
    path: string,
    version: string,
    logicalPath: string,
    conditions: string,
  ) {
    const at = { path, line: entry.line };
    const id = entry.attributes.get("id");
    const author = entry.attributes.get("author");
    if (!id?.trim() || !author?.trim()) return issue("syntax", at);
    const effective = logicalIdentityPath(
      entry.attributes.get("logicalFilePath")?.trim() || logicalPath,
    );
    if (
      [id, author, effective].some(
        (value) => value.length > MAX_METADATA_LENGTH,
      )
    )
      return issue("limit", at);
    const identity = { id, author, logicalPath: effective };
    const key = JSON.stringify([effective, id, author]);
    if (declarations.has(key)) {
      ambiguous.add(key);
      return issue("duplicate", at, identity);
    }
    if (declarations.size === MAX_CHANGESETS) return issue("limit", at);
    const externalSql: string[] = [];
    let missingSql = false;
    for (const sql of entry.sqlFiles) {
      const location = { path, line: sql.line };
      try {
        if (++visits > MAX_VISITS) throw new LiquibaseInputError("limit");
        const target = normalizedReference(
          searchRoot,
          path,
          sql.attributes.get("path") ?? "",
          booleanAttribute(
            sql.attributes.get("relativeToChangelogFile"),
            false,
          ),
        );
        const text = await input(target);
        if (text === undefined) {
          issue("missingSql", { ...location, referenced: target });
          missingSql = true;
        } else {
          externalSql.push(fileTextVersion(text));
          if (text.includes("${"))
            issue("variable", { ...location, referenced: target });
        }
      } catch (error) {
        inputProblem(error, location);
        missingSql = true;
      }
      if (limited) break;
    }
    declarations.set(key, {
      ...identity,
      signature: entry.signature,
      conditions,
      references: missingSql ? undefined : JSON.stringify(externalSql),
      location: { ...at, version },
    });
  }

  async function visit(
    path: string,
    stack: string[],
    inheritedLogical: string | undefined,
    includeLogical: string | undefined,
    inheritedConditions: string,
    from?: { at: Reference; optional: boolean },
  ) {
    const reference = from?.at ?? { path };
    signal.throwIfAborted();
    await setImmediate();
    signal.throwIfAborted();
    if (stack.includes(path)) return issue("cycle", reference);
    if (++visits > MAX_VISITS || stack.length >= MAX_INCLUDE_DEPTH)
      return issue("limit", reference);
    if (!/\.(xml|ya?ml)$/i.test(path)) return issue("unsupported", reference);
    let source: string | undefined;
    try {
      source = await input(path);
    } catch (error) {
      return inputProblem(error, reference);
    }
    if (source === undefined) {
      if (from)
        issue(from.optional ? "optionalInclude" : "missingInclude", from.at);
      else rootMissing = true;
      return;
    }
    let document: Changelog;
    try {
      document =
        parsed.get(path) ??
        (/\.xml$/i.test(path)
          ? parseXmlChangelog(source)
          : parseYamlChangelog(source));
      parsed.set(path, document);
    } catch {
      return issue("syntax", { path });
    }
    const version = fileTextVersion(source);
    const ownLogical = document.attributes.get("logicalFilePath")?.trim();
    const parentsLogical = ownLogical || inheritedLogical;
    const logicalPath =
      ownLogical ||
      includeLogical ||
      inheritedLogical ||
      relative(searchRoot, path);
    const conditions = conditionVersion(
      inheritedConditions,
      document.attributes,
    );
    if (
      [...document.attributes.keys()].some(
        (key) => !changelogAttributes.has(key),
      )
    )
      issue("unsupported", { path });
    if (
      [...document.attributes.values()].some((value) => value.includes("${"))
    ) {
      issue("variable", { path });
      return;
    }
    for (const entry of document.entries) {
      if (limited) break;
      signal.throwIfAborted();
      const at = { path, line: entry.line };
      if (
        entry.signature.includes("${") ||
        [...entry.attributes.values()].some((value) => value.includes("${"))
      ) {
        issue("variable", at);
        continue;
      }
      if (entry.unsupported) {
        issue("unsupported", at);
        if (entry.name === "include") continue;
      }
      switch (entry.name) {
        case "changeSet":
          await addDeclaration(entry, path, version, logicalPath, conditions);
          break;
        case "preConditions":
          preconditions.push(fileTextVersion(entry.signature));
          break;
        case "include": {
          if (
            [...entry.attributes.keys()].some(
              (key) => !includeAttributes.has(key),
            )
          ) {
            issue("unsupported", at);
            break;
          }
          let target: string;
          let optional: boolean;
          try {
            target = normalizedReference(
              searchRoot,
              path,
              entry.attributes.get("file") ?? "",
              booleanAttribute(
                entry.attributes.get("relativeToChangelogFile"),
                false,
              ),
            );
            optional = !booleanAttribute(
              entry.attributes.get("errorIfMissing"),
              true,
            );
          } catch (error) {
            inputProblem(error, at);
            break;
          }
          await visit(
            target,
            [...stack, path],
            parentsLogical,
            entry.attributes.get("logicalFilePath")?.trim(),
            conditionVersion(conditions, entry.attributes),
            { at: { ...at, referenced: target }, optional },
          );
          break;
        }
        case "includeAll":
          issue("includeAll", at);
          break;
        default:
          issue("unsupported", at);
      }
    }
  }

  if (!withinRoot(searchRoot, changelog))
    issue("outsideSearchRoot", { path: changelog });
  else if (changelog.split("/").length > MAX_PATH_DEPTH)
    issue("limit", { path: changelog });
  else await visit(changelog, [], undefined, undefined, "");
  return {
    declarations,
    ambiguous,
    issues,
    rootMissing,
    preconditions: JSON.stringify(preconditions),
  };
}
