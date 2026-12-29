import type { KotlinToolFailure } from "./toolProcess.ts";

export const KTOR_MAX_ROUTES = 256;
export const KTOR_MAX_PATH_CODE_UNITS = 4096;

export const KTOR_ROUTE_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;
type Method = (typeof KTOR_ROUTE_METHODS)[number];
const HTTP_ROUTE_METHODS = new Set<string>(KTOR_ROUTE_METHODS);

export type KtorRoute = {
  offset: number;
  method: Method;
  path: string;
  overlappingRouteIndexes?: number[];
};

const PATH_SEGMENT = /^(?:[^%/\\\s{}?#\p{Cc}\p{Cs}]|%[a-f\d]{2})+$/iu;
const INVALID_DECODED_SEGMENT = /[/\\\p{Cc}\p{Cs}\uFFFD]/u;
const PATH_VARIABLE = /^\{[A-Za-z_][A-Za-z0-9_]*\}$/;

function isRoutePath(path: string) {
  if (path === "") return true;
  const segments = path.split("/");
  const variables = new Set<string>();
  return (
    path.startsWith("/") &&
    segments.slice(1).every((segment, index) => {
      if (PATH_VARIABLE.test(segment)) {
        if (variables.has(segment)) return false;
        variables.add(segment);
        return true;
      }
      if (segment === "") return index === segments.length - 2;
      if (!PATH_SEGMENT.test(segment)) return false;
      try {
        const decoded = decodeURIComponent(segment);
        return (
          decoded !== "." &&
          decoded !== ".." &&
          decoded !== "*" &&
          !INVALID_DECODED_SEGMENT.test(decoded)
        );
      } catch {
        return false;
      }
    })
  );
}

export type KtorRoutesResult =
  | { kind: "routes"; routes: KtorRoute[] }
  | {
      kind:
        | KotlinToolFailure
        | "busy"
        | "changed"
        | "inputLimit"
        | "sourceSyntax"
        | "tooManyRoutes"
        | "pathLimit"
        | "trailingSlashPlugin"
        | "ambiguousRoot"
        | "temporaryDirectory"
        | "invalidOutput";
    };

export function readKtorRoutes(
  output: string,
  textLength: number,
): KtorRoutesResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (
    rows.length === 0 &&
    (status === "sourceSyntax" ||
      status === "tooManyRoutes" ||
      status === "pathLimit" ||
      status === "trailingSlashPlugin" ||
      status === "ambiguousRoot")
  )
    return { kind: status };
  if (status !== "routes" || rows.length > KTOR_MAX_ROUTES)
    return { kind: "invalidOutput" };
  const routes: KtorRoute[] = [];
  let previousOffset = -1;
  for (const row of rows) {
    const [position, method, path, extra] = row.split("\t");
    const offset = Number(position);
    if (
      !position ||
      !/^\d+$/.test(position) ||
      offset <= previousOffset ||
      offset >= textLength ||
      !method ||
      !HTTP_ROUTE_METHODS.has(method) ||
      path === undefined ||
      path.length > KTOR_MAX_PATH_CODE_UNITS ||
      !isRoutePath(path) ||
      extra !== undefined
    )
      return { kind: "invalidOutput" };
    routes.push({ offset, method: method as Method, path });
    previousOffset = offset;
  }
  return { kind: "routes", routes: withOverlaps(routes) };
}

function withOverlaps(routes: readonly KtorRoute[]): KtorRoute[] {
  const segments = routes.map(({ path }) =>
    path
      .split("/")
      .map((segment) => (PATH_VARIABLE.test(segment) ? null : segment)),
  );
  return routes.map((route, position) => {
    const selected = segments[position];
    const hasParameters = selected.includes(null);
    const indexes: number[] = [];
    for (const [index, other] of routes.entries()) {
      if (index === position || other.method !== route.method) continue;

      // Ktor gives constant segments priority over parameter segments for the same path.
      const mayMatch =
        route.path === other.path ||
        (route.path === "" && other.path === "/") ||
        (hasParameters &&
          selected.length === segments[index].length &&
          selected.every((segment, part) => {
            const alternative = segments[index][part];
            return (
              segment === alternative ||
              (segment !== "" &&
                alternative !== "" &&
                (segment === null || alternative === null))
            );
          }));
      if (mayMatch) indexes.push(index);
    }
    return indexes.length
      ? { ...route, overlappingRouteIndexes: indexes }
      : route;
  });
}
