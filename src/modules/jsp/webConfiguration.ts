import { parseXmlDocument, type Element } from "slimdom";
import { xmlDeclaredEncoding } from "./xmlSyntax.ts";

const webAppNamespaces = new Set([
  null,
  "http://java.sun.com/xml/ns/j2ee",
  "http://java.sun.com/xml/ns/javaee",
  "http://xmlns.jcp.org/xml/ns/javaee",
  "https://jakarta.ee/xml/ns/jakartaee",
]);

export type JspPageConfiguration = {
  "is-xml"?: string;
  "el-ignored"?: string;
  "deferred-syntax-allowed-as-literal"?: string;
  "page-encoding"?: string;
  taglibUris?: readonly string[];
};

const settings = [
  "is-xml",
  "el-ignored",
  "deferred-syntax-allowed-as-literal",
  "page-encoding",
] as const;

function children(parent: Element, name: string) {
  return parent.children.filter(
    (element) =>
      element.localName === name &&
      element.namespaceURI === parent.namespaceURI,
  );
}

function value(element: Element) {
  if (element.children.length)
    throw Error("web.xml の値を確認できませんでした。");
  return (element.textContent ?? "").trim();
}

function patternRank(pattern: string, resource: string) {
  if (pattern === "") return -1;
  if (pattern === "/") return resource === "/" ? 0 : -1;
  if (/^\*\.[^*/\s]+$/.test(pattern))
    return resource.lastIndexOf(".") > resource.lastIndexOf("/") &&
      resource.slice(resource.lastIndexOf(".") + 1) === pattern.slice(2)
      ? 1
      : -1;
  if (/^\/[^*\s]*\*$/.test(pattern) && pattern.endsWith("/*")) {
    const prefix = pattern.slice(0, -1);
    return resource.startsWith(prefix) || resource === prefix.slice(0, -1)
      ? prefix.length + 1
      : -1;
  }
  if (/^\/[^*\s]*$/.test(pattern)) return pattern === resource ? Infinity : -1;
  throw Error("web.xml の URL パターンを確認できませんでした。");
}

function bestPattern(parent: Element, resource: string) {
  const patterns = children(parent, "url-pattern");
  if (!patterns.length) throw Error("web.xml に URL パターンがありません。");
  return Math.max(
    ...patterns.map((pattern) => patternRank(value(pattern), resource)),
  );
}

export function readJspConfiguration(
  descriptor: string | undefined,
  resource: string,
): JspPageConfiguration | undefined {
  if (descriptor === undefined) return {};
  const encoding = xmlDeclaredEncoding(descriptor);
  if (encoding !== undefined && !/^utf-?8$/i.test(encoding)) return undefined;
  const passthrough =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE/g;
  if (
    [...descriptor.matchAll(passthrough)].some(
      ([token]) => token === "<!DOCTYPE",
    )
  )
    return undefined;
  try {
    const root = parseXmlDocument(descriptor).documentElement;
    if (
      !root ||
      root.localName !== "web-app" ||
      !webAppNamespaces.has(root.namespaceURI)
    )
      return undefined;

    const best = new Map<
      (typeof settings)[number],
      { rank: number; value: string; conflicting?: true }
    >();
    const taglibUris = new Set<string>();
    let bestGroup = -1;
    for (const config of children(root, "jsp-config")) {
      for (const taglib of children(config, "taglib")) {
        const uris = children(taglib, "taglib-uri");
        if (uris.length !== 1) return undefined;
        taglibUris.add(value(uris[0]));
      }
      for (const group of children(config, "jsp-property-group")) {
        const rank = bestPattern(group, resource);
        if (rank < 0) continue;
        bestGroup = Math.max(bestGroup, rank);
        if (
          children(group, "include-prelude").length ||
          children(group, "include-coda").length
        )
          return undefined;
        for (const key of settings) {
          const matches = children(group, key);
          if (!matches.length) continue;
          if (matches.length > 1) return undefined;
          const current = value(matches[0]);
          if (
            key === "page-encoding"
              ? !current
              : !/^(?:true|false)$/.test(current)
          )
            return undefined;
          const previous = best.get(key);
          if (previous?.rank === rank && previous.value !== current)
            previous.conflicting = true;
          if (!previous || rank > previous.rank)
            best.set(key, { rank, value: current });
        }
      }
    }
    if (
      children(root, "servlet-mapping").some((mapping) => {
        const rank = bestPattern(mapping, resource);
        return rank > Math.max(0, bestGroup);
      })
    )
      return undefined;
    if ([...best.values()].some(({ conflicting }) => conflicting))
      return undefined;
    return {
      ...Object.fromEntries(
        Array.from(best, ([key, setting]) => [key, setting.value]),
      ),
      taglibUris: [...taglibUris],
    };
  } catch {
    return undefined;
  }
}
