import { parseDocument } from "yaml";

type RecordValue = Record<string, unknown>;
const METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "TRACE",
] as const;
const MAX_OPENAPI_BYTES = 512 * 1024;
export const MAX_EXPANDED_PARAMETERS = 16_384;
export const MAX_OPENAPI_ENTRIES = 2_048;

const SCALAR_TYPES = ["string", "boolean", "integer", "number"] as const;
export const PATH_PARAMETER = /\{([^{}/]+)\}/g;
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

export type OpenApiParameter = {
  name: string;
  location: "path" | "query";
  type: (typeof SCALAR_TYPES)[number];
};
type DraftRequirements =
  | { parameters: OpenApiParameter[]; problem?: never }
  | { problem: DraftProblem; parameters?: never };
export type OpenApiOperation = {
  method: (typeof METHODS)[number];
  path: string;
} & DraftRequirements;
export type DraftProblem =
  | "method"
  | "security"
  | "requestBody"
  | "parameters"
  | "reference";
export type OpenApiDocument =
  | {
      kind: "operations";
      operations: OpenApiOperation[];
      unresolvedPaths: string[];
    }
  | { kind: "invalid" }
  | { kind: "tooLarge" }
  | { kind: "tooComplex"; limit: "operations" | "parameters" };

function record(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readOpenApi(path: string, source: string): OpenApiDocument {
  if (
    source.length > MAX_OPENAPI_BYTES ||
    new TextEncoder().encode(source).length > MAX_OPENAPI_BYTES
  )
    return { kind: "tooLarge" };
  let document: unknown;
  try {
    if (/\.json$/i.test(path))
      document = JSON.parse(source.replace(/^\uFEFF/, ""));
    else {
      const yaml = parseDocument(source, { stringKeys: true });
      if (yaml.errors.length || yaml.warnings.length)
        return { kind: "invalid" };
      document = yaml.toJS({ maxAliasCount: 50 });
    }
  } catch {
    return { kind: "invalid" };
  }
  if (
    !record(document) ||
    typeof document.openapi !== "string" ||
    !/^3\.1\.\d+$/.test(document.openapi) ||
    (document.paths !== undefined && !record(document.paths))
  )
    return { kind: "invalid" };

  const localPathItem = localReferences(document, mergePathItem);
  const localDefinition = localReferences(document);
  const operations: OpenApiOperation[] = [];
  const unresolvedPaths: string[] = [];
  const expansion = { remainingParameters: MAX_EXPANDED_PARAMETERS };
  for (const [path, definition] of Object.entries(document.paths ?? {})) {
    if (!path.startsWith("/")) continue;
    const pathItem = localPathItem(definition);
    if (!pathItem) {
      if (operations.length + unresolvedPaths.length === MAX_OPENAPI_ENTRIES)
        return { kind: "tooComplex", limit: "operations" };
      unresolvedPaths.push(path);
      continue;
    }
    for (const method of METHODS) {
      const methodName = method.toLowerCase();
      if (!Object.hasOwn(pathItem, methodName)) continue;
      if (operations.length + unresolvedPaths.length === MAX_OPENAPI_ENTRIES)
        return { kind: "tooComplex", limit: "operations" };
      const operation = pathItem[methodName];
      const requirements = record(operation)
        ? draftRequirements(
            document,
            localDefinition,
            expansion,
            pathItem,
            path,
            method,
            operation,
          )
        : { problem: "reference" as const };
      if (!requirements) return { kind: "tooComplex", limit: "parameters" };
      operations.push({ method, path, ...requirements });
    }
  }
  return { kind: "operations", operations, unresolvedPaths };
}

type ResolveReference = (value: unknown) => RecordValue | undefined;

function localReferences(
  document: RecordValue,
  applyReference?: (
    reference: RecordValue,
    target: RecordValue,
  ) => RecordValue | undefined,
): ResolveReference {
  const resolved = new WeakMap<RecordValue, RecordValue | undefined>();
  return (value) => {
    const chain: RecordValue[] = [];
    const visited = new Set<RecordValue>();
    let target = record(value) ? value : undefined;
    while (target && Object.hasOwn(target, "$ref")) {
      if (resolved.has(target)) {
        target = resolved.get(target);
        break;
      }
      if (visited.has(target)) {
        target = undefined;
        break;
      }
      visited.add(target);
      chain.push(target);
      target = localPointer(document, target.$ref);
    }
    for (const reference of chain.reverse()) {
      if (target && applyReference) target = applyReference(reference, target);
      resolved.set(reference, target);
    }
    return target;
  };
}

function localPointer(document: RecordValue, reference: unknown) {
  if (typeof reference !== "string" || !reference.startsWith("#/"))
    return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(2));
  } catch {
    return undefined;
  }
  let value: unknown = document;
  for (const token of pointer.split("/")) {
    const key = token.replace(/~1/g, "/").replace(/~0/g, "~");
    if (
      /~(?![01])/.test(token) ||
      (!record(value) && !Array.isArray(value)) ||
      !Object.hasOwn(value, key)
    )
      return undefined;
    value = Reflect.get(value, key);
  }
  return record(value) ? value : undefined;
}

const PATH_ITEM_FIELDS = [
  "parameters",
  "servers",
  "summary",
  "description",
  ...METHODS.map((method) => method.toLowerCase()),
];

function mergePathItem(reference: RecordValue, target: RecordValue) {
  const fields = PATH_ITEM_FIELDS.filter((field) =>
    Object.hasOwn(reference, field),
  );
  if (!fields.length) return target;
  // OpenAPI leaves a field defined on both Path Items undefined.
  if (fields.some((field) => Object.hasOwn(target, field))) return undefined;
  return {
    ...target,
    ...Object.fromEntries(fields.map((field) => [field, reference[field]])),
  };
}

function draftRequirements(
  document: RecordValue,
  localDefinition: ResolveReference,
  expansion: { remainingParameters: number },
  pathItem: RecordValue,
  path: string,
  method: OpenApiOperation["method"],
  operation: RecordValue,
): DraftRequirements | undefined {
  if (method === "TRACE") return { problem: "method" };
  const security = Object.hasOwn(operation, "security")
    ? operation.security
    : document.security;
  if (
    security !== undefined &&
    (!Array.isArray(security) ||
      (security.length > 0 &&
        !security.some((item) => record(item) && !Object.keys(item).length)))
  )
    return { problem: "security" };

  if (Object.hasOwn(operation, "requestBody")) {
    const body = localDefinition(operation.requestBody);
    if (!body) return { problem: "reference" };
    if (body.required !== undefined && body.required !== false)
      return { problem: "requestBody" };
  }

  const definitions: {
    name: string;
    location: string;
    definition: RecordValue;
  }[] = [];
  const positionsByLocation = new Map<string, Map<string, number>>();
  for (const parameterList of [pathItem.parameters, operation.parameters]) {
    if (parameterList === undefined) continue;
    if (!Array.isArray(parameterList)) return { problem: "parameters" };
    // A small document can share a parameter array across many paths.
    expansion.remainingParameters -= parameterList.length;
    if (expansion.remainingParameters < 0) return undefined;
    for (const value of parameterList) {
      const definition = localDefinition(value);
      if (!definition) return { problem: "reference" };
      const { name, in: location, required } = definition;
      if (
        typeof name !== "string" ||
        !name ||
        LONE_SURROGATE.test(name) ||
        typeof location !== "string" ||
        !["path", "query", "header", "cookie"].includes(location) ||
        (required !== undefined && typeof required !== "boolean")
      )
        return { problem: "parameters" };
      let positions = positionsByLocation.get(location);
      if (!positions) {
        positions = new Map();
        positionsByLocation.set(location, positions);
      }
      const position = positions.get(name) ?? definitions.length;
      positions.set(name, position);
      definitions[position] = { name, location, definition };
    }
  }

  const placeholders = new Set(
    Array.from(path.matchAll(PATH_PARAMETER), ([, name]) => name),
  );
  if (/[{}]/.test(path.replace(PATH_PARAMETER, "")))
    return { problem: "parameters" };

  const parameters: OpenApiParameter[] = [];
  for (const { name, location, definition } of definitions) {
    if (location === "path") {
      if (definition.required !== true || !placeholders.delete(name))
        return { problem: "parameters" };
    } else if (definition.required !== true) continue;
    if (
      location === "header" &&
      /^(accept|content-type|authorization)$/i.test(name)
    )
      continue;
    if (location !== "path" && location !== "query")
      return { problem: "parameters" };
    const schema = definition.schema;
    const type =
      record(schema) && !Object.hasOwn(schema, "$ref")
        ? SCALAR_TYPES.find((type) => type === schema.type)
        : undefined;
    const defaultStyle = location === "path" ? "simple" : "form";
    if (
      !type ||
      Object.hasOwn(definition, "content") ||
      (definition.style !== undefined && definition.style !== defaultStyle) ||
      definition.allowReserved === true
    )
      return { problem: "parameters" };
    parameters.push({ name, location, type });
  }
  return placeholders.size ? { problem: "parameters" } : { parameters };
}
