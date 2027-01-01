import {
  ErrorCode,
  getLanguageService,
  InsertTextFormat,
  SchemaDraft,
  TextDocument,
  type ASTNode,
  type JSONSchema,
  type Position,
} from "vscode-json-languageservice";

import { getLocation } from "jsonc-parser";
import { isObject, prepareRuntimeSchema } from "./jsonSchemaDraft7.ts";
import { preservesNumber, readJsonDocument } from "./jsonPathDocument.ts";

export type SchemaInput = {
  text: string;
  schema: string;
  path: string;
  schemaPath: string;
  offset?: number;
};

export type SchemaResult = {
  incomplete?: boolean;
  issue?:
    | "number"
    | "schema"
    | "conflict"
    | "reference"
    | "unsupported"
    | "limit"
    | "syntax";
  diagnostics: { start: number; end: number; message: string }[];
  completions: {
    label: string;
    filterText?: string;
    start: number;
    end: number;
    insertText: string;
    snippet: boolean;
  }[];
};

const MAX_JSON_CODE_UNITS = 512 * 1024;
const MAX_COMPLETION_COUNT = 100;
// すべての警告をエディターで追跡し、件数を押すたびに本文順に並べるため、一覧操作と同じ規模に抑える。
const MAX_SCHEMA_WARNINGS = 100;
const COMPLETION_PLACEHOLDER = "null";
const DRAFT_07 = "http://json-schema.org/draft-07/schema#";
const JSON_SETTINGS = {
  comments: "error",
  trailingCommas: "error",
  schemaDraft: SchemaDraft.v7,
} as const;
function noSchemaResults(
  issue: NonNullable<SchemaResult["issue"]>,
): SchemaResult {
  return { issue, diagnostics: [], completions: [] };
}

function workspaceUri(path: string) {
  return `grove-schema:///workspace/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function resolvedUri(relativePath: string, resource: string) {
  try {
    const url = new URL(relativePath, resource);
    if (url.protocol === "grove-schema:") {
      url.pathname = url.pathname
        .split("/")
        .map((part) => encodeURIComponent(decodeURIComponent(part)))
        .join("/");
    }
    return url.href.replace(/#$/u, "");
  } catch {
    return undefined;
  }
}

function hasUnsafeSnippetVariable(insertText: string) {
  // Monaco は変数をクリップボードやファイルパスに展開する。
  for (const [token] of insertText.matchAll(
    /\\[\\$}]|\$(?:\d+|\{\d+(?=[:}]))|\$/gu,
  )) {
    if (token === "$") return true;
  }
  return false;
}

function matchesInOrder(typed: string, filterText: string) {
  let from = 0;
  for (const character of typed) {
    const match = filterText.indexOf(character, from);
    if (match === -1) return false;
    from = match + character.length;
  }
  return true;
}

function hasUnrepresentableNumber(root: ASTNode, text: string): boolean {
  const pendingNodes = [root];
  for (let node = pendingNodes.pop(); node; node = pendingNodes.pop()) {
    // 言語サービスは未完の数値リテラルを NaN のノードとして残す。
    if (
      node.type === "number" &&
      !Number.isNaN(node.value) &&
      !preservesNumber(text.slice(node.offset, node.offset + node.length))
    )
      return true;
    for (const child of node.children ?? []) pendingNodes.push(child);
  }
  return false;
}

export async function analyzeJsonSchema(
  input: SchemaInput,
): Promise<SchemaResult> {
  if (
    input.text.length > MAX_JSON_CODE_UNITS ||
    input.schema.length > MAX_JSON_CODE_UNITS
  )
    return noSchemaResults("limit");

  const selected = readJsonDocument(input.schema.replace(/^\uFEFF/u, ""));
  if ("error" in selected) {
    if (selected.error === "document-number") return noSchemaResults("number");
    return noSchemaResults(
      selected.error === "document-depth" ? "limit" : "schema",
    );
  }
  let schema: unknown = selected.value;
  const source = readJsonDocument(input.text);
  if ("error" in source) {
    if (source.error === "document-number") return noSchemaResults("number");
    if (source.error === "document-depth") return noSchemaResults("limit");
  }
  if (typeof schema === "boolean") schema = schema ? {} : { not: {} };
  if (!isObject(schema)) return noSchemaResults("schema");
  const draft = schema.$schema;
  if (draft !== undefined && typeof draft !== "string")
    return noSchemaResults("schema");
  if (
    typeof draft === "string" &&
    !/^https?:\/\/json-schema\.org\/draft-07\/schema#?$/u.test(draft)
  )
    return noSchemaResults("unsupported");

  const service = getLanguageService({
    workspaceContext: {
      resolveRelativePath: (relative, resource) =>
        resolvedUri(relative, resource) ?? relative,
    },
  });
  service.configure({ allowComments: false });
  const metaDocument = TextDocument.create(
    "grove-schema:///schema.json",
    "json",
    1,
    JSON.stringify({ ...schema, $schema: DRAFT_07 }),
  );
  if (
    (
      await service.doValidation(
        metaDocument,
        service.parseJSONDocument(metaDocument),
        JSON_SETTINGS,
      )
    ).length
  )
    return noSchemaResults("schema");

  const runtimeIssue = prepareRuntimeSchema(
    schema,
    "value" in source ? source.value : undefined,
  );
  if (runtimeIssue) return noSchemaResults(runtimeIssue);

  const schemaUri = workspaceUri(input.schemaPath);
  const document = TextDocument.create(
    workspaceUri(input.path),
    "json",
    1,
    input.text,
  );
  const parsed = service.parseJSONDocument(document);
  const syntaxIssue = "error" in source;
  if (
    syntaxIssue &&
    parsed.root &&
    hasUnrepresentableNumber(parsed.root, input.text)
  )
    return noSchemaResults("number");
  const schemaDeclarations =
    parsed.root?.type === "object"
      ? parsed.root.properties.filter(
          ({ keyNode }) => keyNode.value === "$schema",
        )
      : [];
  const declaration = schemaDeclarations.at(0)?.valueNode;
  let selectedUri = schemaUri;
  if (declaration) {
    if (schemaDeclarations.length !== 1 || declaration.type !== "string")
      return noSchemaResults("conflict");
    const declaredUri = resolvedUri(declaration.value, document.uri);
    const declaredId =
      typeof schema.$id === "string"
        ? resolvedUri(schema.$id, schemaUri)
        : undefined;
    if (
      !declaredUri ||
      (declaredUri !== schemaUri && declaredUri !== declaredId)
    )
      return noSchemaResults("conflict");
    selectedUri = /^[a-z][a-z\d+.-]*:/iu.test(declaration.value)
      ? declaration.value
      : declaredUri;
  }
  service.configure({
    allowComments: false,
    schemas: [
      { fileMatch: ["**"], uri: selectedUri, schema: schema as JSONSchema },
    ],
  });

  // 未完の本文では架空の必須項目違反を出さず、参照を解決できた場合だけ補完する。
  const target = syntaxIssue
    ? TextDocument.create(document.uri, "json", 1, "{}")
    : document;
  const diagnostics = await service.doValidation(
    target,
    syntaxIssue ? service.parseJSONDocument(target) : parsed,
    JSON_SETTINGS,
  );
  if (diagnostics.some(({ code }) => code === ErrorCode.SchemaResolveError))
    return noSchemaResults("reference");
  if (
    diagnostics.some(({ code }) => code === ErrorCode.SchemaUnsupportedFeature)
  )
    return noSchemaResults("unsupported");
  if (!syntaxIssue && diagnostics.length > MAX_SCHEMA_WARNINGS)
    return noSchemaResults("limit");
  const location =
    input.offset === undefined
      ? undefined
      : getLocation(input.text, input.offset);
  const completionOffset =
    location?.path.length === 1 && location.path[0] === "$schema"
      ? undefined
      : input.offset;
  const completionNode =
    syntaxIssue && completionOffset !== undefined
      ? parsed.getNodeFromOffset(completionOffset, true)
      : undefined;
  // 5.3.11 は候補位置の値を照合から除くが、値ノードがないと required の違反に数える。
  const placeholderAt =
    completionOffset !== undefined &&
    completionNode?.type === "property" &&
    !completionNode.valueNode &&
    completionNode.colonOffset !== undefined &&
    completionOffset > completionNode.colonOffset &&
    /^[\t\r\n ]*$/u.test(
      input.text.slice(completionNode.colonOffset + 1, completionOffset),
    ) &&
    /^[\t\r\n ]*(?:[,}\]]|$)/u.test(input.text.slice(completionOffset))
      ? completionOffset
      : undefined;
  const completionDocument =
    placeholderAt === undefined
      ? document
      : TextDocument.create(
          document.uri,
          document.languageId,
          document.version,
          input.text.slice(0, placeholderAt) +
            COMPLETION_PLACEHOLDER +
            input.text.slice(placeholderAt),
        );
  const candidates =
    completionOffset === undefined
      ? undefined
      : await service.doComplete(
          completionDocument,
          completionDocument.positionAt(
            placeholderAt === undefined ? completionOffset : placeholderAt + 1,
          ),
          placeholderAt === undefined
            ? parsed
            : service.parseJSONDocument(completionDocument),
        );

  function sourceOffset(position: Position) {
    const offset = completionDocument.offsetAt(position);
    return placeholderAt === undefined || offset <= placeholderAt
      ? offset
      : Math.max(placeholderAt, offset - COMPLETION_PLACEHOLDER.length);
  }

  const exactMatches: SchemaResult["completions"] = [];
  const prefixMatches: SchemaResult["completions"] = [];
  const fuzzyMatches: SchemaResult["completions"] = [];
  const otherCandidates: SchemaResult["completions"] = [];
  let totalCandidates = 0;
  for (const candidate of candidates?.items ?? []) {
    const edit = candidate.textEdit;
    const snippet = candidate.insertTextFormat === InsertTextFormat.Snippet;
    if (
      !edit ||
      candidate.additionalTextEdits?.length ||
      (snippet && hasUnsafeSnippetVariable(edit.newText))
    )
      continue;

    const range = "range" in edit ? edit.range : edit.replace;
    const start = sourceOffset(range.start);
    // Monaco は置換範囲の先頭からカーソルまでを使うため、開き引用符も照合する。
    const typed = input.text
      .slice(start, input.offset)
      .trimStart()
      .toLowerCase();
    const filter = (candidate.filterText ?? candidate.label).toLowerCase();
    let group = otherCandidates;
    if (
      typed &&
      (filter === typed || (typed.startsWith('"') && filter === typed + '"'))
    ) {
      group = exactMatches;
    } else if (filter.startsWith(typed)) {
      group = prefixMatches;
    } else if (matchesInOrder(typed, filter)) {
      group = fuzzyMatches;
    }
    totalCandidates++;
    if (group.length === MAX_COMPLETION_COUNT) continue;
    group.push({
      label: candidate.label,
      filterText: candidate.filterText,
      start,
      end: sourceOffset(range.end),
      insertText: edit.newText,
      snippet,
    });
  }

  return {
    ...(totalCandidates > MAX_COMPLETION_COUNT ? { incomplete: true } : {}),
    ...(syntaxIssue ? { issue: "syntax" as const } : {}),
    diagnostics: syntaxIssue
      ? []
      : diagnostics.map(({ range, message }) => ({
          start: document.offsetAt(range.start),
          end: document.offsetAt(range.end),
          message: typeof message === "string" ? message : message.value,
        })),
    completions: [
      ...exactMatches,
      ...prefixMatches,
      ...fuzzyMatches,
      ...otherCandidates,
    ].slice(0, MAX_COMPLETION_COUNT),
  };
}
