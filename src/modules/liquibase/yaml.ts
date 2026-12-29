import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type Node,
  type YAMLMap,
} from "yaml";
import {
  changelogAttributes,
  hasExternalChangeInput,
  type Changelog,
  type ChangelogEntry,
  type SqlReference,
} from "./changelog.ts";

function malformed() {
  return Error("Invalid Liquibase YAML");
}

function entries(map: YAMLMap) {
  return map.items.map(({ key, value }) => {
    if (!isScalar(key) || typeof key.value !== "string" || key.tag)
      throw malformed();
    return {
      key: key.value,
      offset: key.range?.[0] ?? 0,
      value: value as Node | null,
    };
  });
}

function attributes(map: YAMLMap) {
  return new Map(
    entries(map).flatMap(({ key, value }) =>
      isScalar(value) && value.value !== null
        ? [[key, String(value.value)] as const]
        : [],
    ),
  );
}

type StructureRole =
  | "value"
  | "changeSet"
  | "changes"
  | "preconditions"
  | "sqlVisitors";

const changeSetAttributes = new Set([
  "id",
  "author",
  "alwaysRun",
  "runAlways",
  "runOnChange",
  "runWith",
  "runWithSpoolFile",
  "context",
  "contextFilter",
  "labels",
  "dbms",
  "runInTransaction",
  "created",
  "runOrder",
  "ignore",
  "comment",
  "objectQuotingStrategy",
  "failOnError",
  "onValidationFail",
]);

function sortFields(fields: ReturnType<typeof entries>) {
  return fields.sort(({ key: left }, { key: right }) =>
    left < right ? -1 : 1,
  );
}

const preconditionAttributes = new Set([
  "onFail",
  "onError",
  "onSqlOutput",
  "onFailMessage",
  "onErrorMessage",
]);
const sqlVisitorAttributes = new Set([
  "dbms",
  "context",
  "contextFilter",
  "labels",
  "applyToRollback",
]);

function attributesBeforeDeclarations(
  fields: ReturnType<typeof entries>,
  names: ReadonlySet<string>,
) {
  const attributes = [];
  const declarations = [];
  for (const field of fields) {
    if (names.has(field.key)) attributes.push(field);
    else declarations.push(field);
  }
  return [...sortFields(attributes), ...declarations];
}

function declarationRole(name: string): StructureRole {
  switch (name) {
    case "changeSet":
      return "changeSet";
    case "changes":
    case "rollback":
      return "changes";
    case "preconditions":
    case "preConditions":
      return "preconditions";
    case "modifySql":
      return "sqlVisitors";
    default:
      return "value";
  }
}

function childRole(parent: StructureRole, name: string): StructureRole {
  if (parent === "changeSet" || parent === "changes")
    return declarationRole(name);
  if (
    parent === "preconditions" &&
    (name === "and" || name === "or" || name === "not")
  )
    return "preconditions";
  return "value";
}

function orderedFields(
  fields: ReturnType<typeof entries>,
  role: StructureRole,
) {
  // Change declarations, preconditions and SQL visitors run in map entry order.
  switch (role) {
    case "changeSet":
      return attributesBeforeDeclarations(
        fields.filter(({ key }) => key !== "logicalFilePath"),
        changeSetAttributes,
      );
    case "preconditions":
      return attributesBeforeDeclarations(fields, preconditionAttributes);
    case "sqlVisitors":
      return attributesBeforeDeclarations(fields, sqlVisitorAttributes);
    case "changes":
      return fields;
    case "value":
      return sortFields(fields);
  }
}

function structure(
  node: Node | null,
  depth = 0,
  role: StructureRole = "value",
): unknown {
  if (node === null) return null;
  if (depth > 64 || isAlias(node) || node.tag) throw malformed();
  if (isScalar(node)) {
    const value: unknown = node.value;
    if (typeof value === "bigint") return ["integer", value.toString()];
    if (
      value instanceof Date ||
      (typeof value === "number" && !Number.isFinite(value))
    )
      throw malformed();
    return value;
  }
  if (isSeq(node))
    return node.items.map((child) =>
      structure(child as Node | null, depth + 1, role),
    );
  return orderedFields(entries(node), role).map(({ key, value }) => [
    key,
    structure(value, depth + 1, childRole(role, key)),
  ]);
}

function externalInput(node: Node | null, allowSqlPath = false): boolean {
  if (isMap(node))
    return entries(node).some(
      ({ key, value }) =>
        (!(allowSqlPath && key === "path") && hasExternalChangeInput(key)) ||
        externalInput(value),
    );
  return (
    isSeq(node) &&
    node.items.some((child) => externalInput(child as Node | null))
  );
}

function changeInputs(changeSet: YAMLMap, lines: LineCounter) {
  const sqlFiles: SqlReference[] = [];
  let unsupported = false;
  function collect({ key, value, offset }: ReturnType<typeof entries>[number]) {
    if (key === "sqlFile" && isMap(value)) {
      sqlFiles.push({
        line: lines.linePos(offset).line,
        attributes: attributes(value),
      });
      unsupported ||= externalInput(value, true);
    } else {
      unsupported ||=
        key === "sqlFile" ||
        hasExternalChangeInput(key) ||
        externalInput(value);
    }
  }
  for (const field of entries(changeSet)) {
    if (field.key !== "changes" && field.key !== "rollback") {
      collect(field);
      continue;
    }
    const list = isSeq(field.value) ? field.value.items : [field.value];
    for (const change of list) {
      if (isMap(change))
        for (const definition of entries(change)) collect(definition);
    }
  }
  return { sqlFiles, unsupported };
}

export function parseYamlChangelog(source: string): Changelog {
  const lines = new LineCounter();
  // SnakeYAML uses YAML 1.1 implicit scalars, including numeric changeset IDs.
  const document = parseDocument(source, {
    lineCounter: lines,
    version: "1.1",
    intAsBigInt: true,
    merge: false,
  });
  if (
    document.errors.length ||
    document.warnings.length ||
    !isMap(document.contents)
  )
    throw malformed();
  const root = entries(document.contents);
  if (
    root.length !== 1 ||
    root[0].key !== "databaseChangeLog" ||
    !isSeq(root[0].value)
  )
    throw malformed();
  const metadata = new Map<string, string>();
  const declarations: ChangelogEntry[] = [];
  for (const item of root[0].value.items) {
    if (!isMap(item) || item.tag) throw malformed();
    for (const entry of entries(item)) {
      const { key: name, value, offset } = entry;
      if (changelogAttributes.has(name)) {
        structure(value);
        if (!isScalar(value) || value.value === null || metadata.has(name))
          throw malformed();
        metadata.set(name, String(value.value));
        continue;
      }
      const signature = JSON.stringify(
        structure(value, 0, declarationRole(name)),
      );
      const entryAttributes = isMap(value)
        ? attributes(value)
        : new Map<string, string>();
      const { sqlFiles, unsupported } =
        name === "changeSet" && isMap(value)
          ? changeInputs(value, lines)
          : {
              sqlFiles: [],
              unsupported:
                name === "include"
                  ? !isMap(value) ||
                    entries(value).length !== entryAttributes.size
                  : name === "preConditions" && externalInput(value),
            };
      declarations.push({
        name,
        line: lines.linePos(offset).line,
        attributes: entryAttributes,
        signature,
        sqlFiles,
        ...(unsupported && { unsupported: true as const }),
      });
    }
  }
  return { attributes: metadata, entries: declarations };
}
