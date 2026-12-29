export const PATH_PARAMETER = /\{([^{}/]+)\}/g;
export const JAKARTA_PATH_SEPARATOR = /[\\/]/;
export const SCALAR_TYPES = ["string", "boolean", "integer", "number"] as const;
export type RequestDraftParameter = {
  name: string;
  location: "path" | "query";
  type: (typeof SCALAR_TYPES)[number];
};

type OverlappingPaths = {
  paths: readonly string[];
  indexes: readonly number[];
};

export type RequestDraftTarget = {
  method: string;
  path: string;
  parameters?: readonly RequestDraftParameter[];
  expansion?: "openFeign" | "jakartaRest" | "ktor";
  overlappingPaths?: OverlappingPaths;
};

const LOOPBACK_BASE =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/[^\s?#\\{}]*)?$/i;

// URL normalizes dot segments, including encoded dots, before a request is sent.
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;
const UNSAFE_PATH_TEXT = /[\p{Cc}\uD800-\uDFFF]|%(?![\da-f]{2})/iu;
const UNSAFE_KTOR_MOUNT = /\/\/|%(?:[01][\da-f]|2f|5c|7f)/i;
const MAX_HTTP_DRAFT_BYTES = 512 * 1024;

function encodeParameter(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeOpenFeignValue(value: string) {
  // Feign preserves whole pre-encoded scalar values and decodes uppercase %2F.
  const alreadyEncoded =
    /^[A-Za-z0-9._~%-]*$/.test(value) && /%[0-9a-f]{2}/i.test(value);
  return (alreadyEncoded ? value : encodeParameter(value)).replaceAll(
    "%2F",
    "/",
  );
}

function validInput(type: RequestDraftParameter["type"], value: string) {
  if (/[\uD800-\uDFFF]/u.test(value)) return false;
  switch (type) {
    case "string":
      return true;
    case "boolean":
      return value === "true" || value === "false";
    case "integer":
      return /^-?(?:0|[1-9]\d*)$/.test(value);
    case "number":
      return (
        /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) &&
        Number.isFinite(Number(value))
      );
  }
}

function sameDecodedSegment(left: string, right: string) {
  try {
    return decodeURIComponent(left) === decodeURIComponent(right);
  } catch {
    return false;
  }
}

function matchesOtherPath(
  path: string,
  { paths, indexes }: OverlappingPaths,
  decodedConstants: boolean,
  bareRoot: boolean,
) {
  const pathSegments = path.split("/");
  return indexes.some((index) => {
    if (bareRoot && paths[index] === "/") return true;
    const templateSegments = paths[index]?.split("/");
    return (
      templateSegments?.length === pathSegments.length &&
      templateSegments.every((segment, position) => {
        const actual = pathSegments[position];
        return (
          segment === actual ||
          segment.startsWith("{") ||
          (decodedConstants && sameDecodedSegment(segment, actual))
        );
      })
    );
  });
}

type HttpDraftPreview =
  | { kind: "ready"; draft: string }
  | { kind: "overlappingPath" }
  | undefined;

export function httpDraft(
  operation: RequestDraftTarget,
  base: string,
  values: readonly (string | undefined)[] = [],
) {
  const preview = inspectHttpDraft(operation, base, values);
  return preview?.kind === "ready" ? preview.draft : undefined;
}

export function inspectHttpDraft(
  operation: RequestDraftTarget,
  base: string,
  values: readonly (string | undefined)[] = [],
): HttpDraftPreview {
  if (
    !operation.parameters ||
    !LOOPBACK_BASE.test(base) ||
    UNSAFE_PATH_TEXT.test(base) ||
    DOT_SEGMENT.test(base)
  )
    return undefined;
  const server = URL.parse(base);
  if (!server || server.port === "0") return undefined;

  const ktor = operation.expansion === "ktor";
  if (ktor && UNSAFE_KTOR_MOUNT.test(server.pathname)) return undefined;
  const openFeign = operation.expansion === "openFeign";
  const encodeValue = openFeign ? encodeOpenFeignValue : encodeParameter;
  const pathValues = new Map<string, string>();
  const query: string[] = [];
  for (const [index, parameter] of operation.parameters.entries()) {
    const value = values[index];
    if (value === undefined || !validInput(parameter.type, value))
      return undefined;
    const encoded = encodeValue(value);
    if (UNSAFE_PATH_TEXT.test(encoded)) return undefined;
    if (parameter.location === "path") {
      if (
        ((ktor || operation.expansion === "jakartaRest") &&
          JAKARTA_PATH_SEPARATOR.test(value)) ||
        (ktor && /[\p{Cc}\uFFFD]/u.test(value))
      )
        return undefined;
      const pathValue = openFeign ? encoded.replace(/%2f/gi, "/") : encoded;
      if (pathValue.split("/").includes("")) return undefined;
      pathValues.set(parameter.name, encoded);
    } else {
      const name = encodeParameter(parameter.name);
      query.push(openFeign && value === "" ? name : `${name}=${encoded}`);
    }
  }
  const path = operation.path.replace(
    PATH_PARAMETER,
    (original, name: string) => pathValues.get(name) ?? original,
  );
  const hasNoPath = (openFeign || ktor) && path === "";
  const pathForValidation = openFeign ? path.replace(/%2f/gi, "/") : path;
  if (
    (!hasNoPath && !/^\/(?!\/)[^\s?#\\{}]*$/u.test(path)) ||
    UNSAFE_PATH_TEXT.test(path) ||
    DOT_SEGMENT.test(pathForValidation)
  )
    return undefined;

  const mount = server.pathname.replace(/\/$/, "");
  if (
    operation.overlappingPaths &&
    matchesOtherPath(
      path,
      operation.overlappingPaths,
      ktor,
      ktor && hasNoPath && mount === "",
    )
  )
    return { kind: "overlappingPath" };

  const target = new URL(server.origin + mount + path);
  const draft = `${operation.method} ${target.href}${query.length ? `?${query.join("&")}` : ""}`;
  return draft.length <= MAX_HTTP_DRAFT_BYTES
    ? { kind: "ready", draft }
    : undefined;
}
