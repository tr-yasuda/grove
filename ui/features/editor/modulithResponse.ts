import type { HttpRequest } from "../../../src/modules/http/request.ts";
import type { HttpResult } from "../../../src/modules/http/transport.ts";

export type ApplicationModule = {
  id: string;
  displayName: string;
  basePackage: string;
};

type ApplicationModuleDependency = {
  source: ApplicationModule;
  target: ApplicationModule;
  types: string[];
};

export type ModulithGraph = {
  modules: ApplicationModule[];
  dependencies: ApplicationModuleDependency[];
};

const MAX_MODULES = 2048;
const MAX_MODULE_FIELD_CODE_UNITS = 1024;
const MAX_DEPENDENCY_TYPES = 32;
const MAX_DEPENDENCY_TYPE_CODE_UNITS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonblankString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function parseModulithGraph(
  body: string,
): ModulithGraph | "limits" | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return;
  }
  if (!isRecord(value)) return;
  const definitions = Object.entries(value);
  if (definitions.length > MAX_MODULES) return "limits";

  const modules = new Map<string, ApplicationModule>();
  const dependencyTypes = new Set<string>();
  const references: {
    source: ApplicationModule;
    targetId: string;
    types: string[];
  }[] = [];
  for (const [id, definition] of definitions) {
    if (!isNonblankString(id) || !isRecord(definition)) return;
    const { displayName, basePackage, dependencies } = definition;
    if (
      !isNonblankString(displayName) ||
      !isNonblankString(basePackage) ||
      !Array.isArray(dependencies)
    )
      return;
    if (
      [id, displayName, basePackage].some(
        (field) => field.length > MAX_MODULE_FIELD_CODE_UNITS,
      )
    )
      return "limits";
    const source = { id, displayName, basePackage };
    modules.set(id, source);
    const targets = new Set<string>();
    for (const dependency of dependencies as unknown[]) {
      if (!isRecord(dependency)) return;
      const { target, types } = dependency;
      if (
        !isNonblankString(target) ||
        targets.has(target) ||
        !Array.isArray(types) ||
        types.length === 0
      )
        return;
      if (types.length > MAX_DEPENDENCY_TYPES) return "limits";
      if (!types.every(isNonblankString)) return;
      const edgeTypes = new Set(types);
      for (const type of edgeTypes) {
        if (type.length > MAX_DEPENDENCY_TYPE_CODE_UNITS) return "limits";
        dependencyTypes.add(type);
      }
      if (dependencyTypes.size > MAX_DEPENDENCY_TYPES) return "limits";
      targets.add(target);
      references.push({
        source,
        targetId: target,
        types: [...edgeTypes].sort(),
      });
    }
  }

  const dependencies: ApplicationModuleDependency[] = [];
  for (const { source, targetId, types } of references) {
    const target = modules.get(targetId);
    if (!target) return;
    dependencies.push({ source, target, types });
  }
  return { modules: [...modules.values()], dependencies };
}

type HttpResponse = Extract<HttpResult, { kind: "response" }>;
export type ModulithProblem =
  | "notFound"
  | "access"
  | "status"
  | "truncated"
  | "format"
  | "limits";
export type ModulithResult =
  | { kind: "graph" | "candidate"; graph: ModulithGraph }
  | { kind: "problem"; problem: ModulithProblem };

function inspectResponse(response: HttpResponse): ModulithResult {
  const { status, truncated, body } = response;
  if (status === 404) return { kind: "problem", problem: "notFound" };
  if (status === 401 || status === 403)
    return { kind: "problem", problem: "access" };
  if (status !== 200) return { kind: "problem", problem: "status" };
  if (truncated) return { kind: "problem", problem: "truncated" };

  const graph = body === null ? undefined : parseModulithGraph(body);
  if (graph === "limits") return { kind: "problem", problem: "limits" };
  return graph
    ? { kind: "graph", graph }
    : { kind: "problem", problem: "format" };
}

export function inspectModulithResponse(
  request: HttpRequest,
  response: HttpResponse,
): ModulithResult | undefined {
  if (request.method !== "GET" || response.source === "mock") return;

  const namedEndpoint = /\/modulith\/?$/.test(new URL(request.url).pathname);
  if (namedEndpoint && (response.status !== 200 || response.truncated))
    return inspectResponse(response);

  const mediaType = response.headers
    .find(([name]) => name.toLowerCase() === "content-type")?.[1]
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  const actuatorJson =
    /^application\/vnd\.spring-boot\.actuator\.v\d+\+json$/.test(
      mediaType ?? "",
    );
  if (!actuatorJson && mediaType !== "application/json") return;
  const result = inspectResponse(response);
  if (namedEndpoint && actuatorJson) return result;
  if (result.kind === "graph" && result.graph.modules.length > 0)
    return { kind: "candidate", graph: result.graph };
}
