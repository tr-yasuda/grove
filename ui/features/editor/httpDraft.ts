export const PATH_PARAMETER = /\{([^{}/]+)\}/g;
export const SCALAR_TYPES = ["string", "boolean", "integer", "number"] as const;
export type RequestDraftParameter = {
  name: string;
  location: "path" | "query";
  type: (typeof SCALAR_TYPES)[number];
};

export type RequestDraftTarget = {
  method: string;
  path: string;
  parameters?: readonly RequestDraftParameter[];
};

const LOOPBACK_BASE =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/[^\s?#\\{}]*)?$/i;

// URL normalizes dot segments, including encoded dots, before a request is sent.
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;
const UNSAFE_PATH_TEXT = /[\p{Cc}\uD800-\uDFFF]|%(?![\da-f]{2})/iu;
const MAX_HTTP_DRAFT_BYTES = 512 * 1024;

function encodeParameter(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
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

export function httpDraft(
  operation: RequestDraftTarget,
  base: string,
  values: readonly (string | undefined)[] = [],
) {
  if (
    !operation.parameters ||
    !LOOPBACK_BASE.test(base) ||
    UNSAFE_PATH_TEXT.test(base) ||
    DOT_SEGMENT.test(base)
  )
    return undefined;
  const server = URL.parse(base);
  if (!server || server.port === "0") return undefined;

  const pathValues = new Map<string, string>();
  const query: string[] = [];
  for (const [index, parameter] of operation.parameters.entries()) {
    const value = values[index];
    if (
      value === undefined ||
      (parameter.location === "path" && value === "") ||
      !validInput(parameter.type, value)
    )
      return undefined;
    if (parameter.location === "path") {
      pathValues.set(parameter.name, encodeParameter(value));
    } else {
      query.push(
        `${encodeParameter(parameter.name)}=${encodeParameter(value)}`,
      );
    }
  }
  const path = operation.path.replace(
    PATH_PARAMETER,
    (original, name: string) => pathValues.get(name) ?? original,
  );
  if (
    !/^\/(?!\/)[^\s?#\\{}]*$/u.test(path) ||
    UNSAFE_PATH_TEXT.test(path) ||
    DOT_SEGMENT.test(path)
  )
    return undefined;

  const target = new URL(
    server.origin + server.pathname.replace(/\/$/, "") + path,
  );
  const draft = `${operation.method} ${target.href}${query.length ? `?${query.join("&")}` : ""}`;
  return draft.length <= MAX_HTTP_DRAFT_BYTES ? draft : undefined;
}
