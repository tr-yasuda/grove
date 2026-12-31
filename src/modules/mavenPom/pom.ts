import { parseXmlDocument, type Element } from "slimdom";
import {
  XmlDoctype,
  xmlDeclaredEncoding,
  xmlSourceMarkup,
  type XmlMarkup,
} from "../editor/xmlSource.ts";

const mavenNamespace = "http://maven.apache.org/POM/4.0.0";
type Tag = { start: number; end: number };
export type Coordinates = {
  groupId: string;
  artifactId: string;
  version: string;
};

export class UnsupportedPom extends Error {
  readonly reason: "invalidPom" | "unsupportedModel" | "doctype" | "duplicate";

  constructor(reason: UnsupportedPom["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

function children(parent: Element, name: string) {
  return parent.children.filter((child) => {
    if (child.localName !== name) return false;
    // Maven 3 reads unprefixed fields even after a namespace reset. Treating
    // such a field as absent could substitute an ancestor's coordinates.
    if (child.namespaceURI !== parent.namespaceURI || child.prefix)
      throw new UnsupportedPom("unsupportedModel");
    return true;
  });
}

function one(parent: Element, name: string) {
  const matches = children(parent, name);
  if (matches.length > 1) throw new UnsupportedPom("duplicate");
  return matches[0];
}

function value(element?: Element) {
  if (element === undefined) return undefined;
  if (element.children.length) throw new UnsupportedPom("invalidPom");
  const text = element.textContent ?? "";
  let start = 0;
  let end = text.length;
  while (start < end && text.charCodeAt(start) <= 32) start++;
  while (end > start && text.charCodeAt(end - 1) <= 32) end--;
  return text.slice(start, end);
}

function coordinateValues(element: Element) {
  return {
    groupId: value(one(element, "groupId")),
    artifactId: value(one(element, "artifactId")),
    version: value(one(element, "version")),
  };
}

export type Pom = ReturnType<typeof parsePom>;

export function parsePom(source: string) {
  const encoding = xmlDeclaredEncoding(source);
  if (encoding && !/^utf-?8$/i.test(encoding))
    throw new UnsupportedPom("unsupportedModel");
  let root: Element | null;
  let markup: XmlMarkup[];
  try {
    markup = [...xmlSourceMarkup(source)];
    root = parseXmlDocument(source.replace(/^\uFEFF/, "")).documentElement;
  } catch (error) {
    throw new UnsupportedPom(
      error instanceof XmlDoctype ? "doctype" : "invalidPom",
    );
  }
  if (
    root?.tagName !== "project" ||
    (root.namespaceURI !== null && root.namespaceURI !== mavenNamespace)
  )
    throw new UnsupportedPom("unsupportedModel");
  if (value(one(root, "modelVersion")) !== "4.0.0")
    throw new UnsupportedPom("unsupportedModel");

  const elements = [root, ...root.getElementsByTagName("*")];
  const tags = new Map<Element, Tag>();
  const open: Tag[] = [];
  let elementIndex = 0;
  for (const token of markup) {
    if (token.kind === "open") {
      const element = elements[elementIndex++];
      if (element?.tagName !== token.name)
        throw new UnsupportedPom("invalidPom");
      const tag = { start: token.start, end: token.end };
      tags.set(element, tag);
      if (!source.startsWith("/>", token.end - 2)) open.push(tag);
    } else if (token.kind === "close") {
      const tag = open.pop();
      if (!tag) throw new UnsupportedPom("invalidPom");
      tag.end = token.end;
    }
  }
  if (open.length || elementIndex !== elements.length)
    throw new UnsupportedPom("invalidPom");

  const coordinates = coordinateValues(root);
  const parentElement = one(root, "parent");
  const parent = parentElement && {
    ...coordinateValues(parentElement),
    relativePath: value(one(parentElement, "relativePath")) ?? "../pom.xml",
  };
  const packaging = value(one(root, "packaging"));
  return {
    root,
    tags,
    parentElement,
    markup,
    parent,
    packaging,
    coordinates: {
      groupId: coordinates.groupId ?? parent?.groupId,
      artifactId: coordinates.artifactId,
      version: coordinates.version ?? parent?.version,
    },
  };
}

export function pomPosition(source: string, pom: Pom, element: Element) {
  const start = pom.tags.get(element)?.start;
  if (start === undefined) throw new UnsupportedPom("invalidPom");
  const rows = source
    .slice(0, start)
    .replace(/^\uFEFF/, "")
    .split(/\r\n?|\n/);
  return { line: rows.length, column: rows[rows.length - 1].length + 1 };
}

function hasParentAt(pom: Pom, offset: number) {
  const tag = pom.parentElement && pom.tags.get(pom.parentElement);
  return !!tag && tag.start <= offset && offset < tag.end;
}

function inAttributeValue(
  source: string,
  tag: { start: number; name: string },
  start: number,
  end: number,
) {
  const attribute =
    /[\t\r\n ]+([^\t\r\n =]+)[\t\r\n ]*=[\t\r\n ]*("[^"]*"|'[^']*')/y;
  attribute.lastIndex = tag.start + 1 + tag.name.length;
  while (attribute.lastIndex < start) {
    const match = attribute.exec(source);
    if (!match) return false;
    if (end < attribute.lastIndex - 1)
      return (
        !/^xmlns(?::|$)/.test(match[1]) &&
        start > attribute.lastIndex - match[2].length
      );
  }
  return false;
}

export function pomReferenceAt(source: string, pom: Pom, offset: number) {
  const token = pom.markup.find(
    ({ start, end }) => start <= offset && offset < end,
  );
  if (token?.kind === "other") return;

  const start = source.lastIndexOf("${", offset);
  const end = start < 0 ? -1 : source.indexOf("}", start + 2);
  if (start >= 0 && offset <= end) {
    const name = source.slice(start + 2, end);
    if (name && !/[\s&<>{}$="'/]/u.test(name)) {
      const inText = !token && !/[<>]/.test(source.slice(start, end + 1));
      const inCdata =
        token?.kind === "cdata" &&
        start >= token.start + 9 &&
        end < token.end - 3;
      const inAttribute =
        token?.kind === "open" && inAttributeValue(source, token, start, end);
      if (inText || inCdata || inAttribute)
        return { kind: "property", name } as const;
    }
  }
  if (hasParentAt(pom, offset) && pom.parent)
    return { kind: "parent", parent: pom.parent } as const;
}

export function definesOrganizationField(pom: Pom, field: "name" | "url") {
  const organization = one(pom.root, "organization");
  return !!organization && !!one(organization, field);
}

export function pomProperties(pom: Pom, name: string) {
  const propertyIn = (element: Element) => {
    const properties = one(element, "properties");
    const property = properties && one(properties, name);
    if (property) value(property);
    return property;
  };
  const direct = propertyIn(pom.root);
  const profiles = one(pom.root, "profiles");
  const profileIds = new Set<string>();
  const profiled: { profile: string; element: Element }[] = [];
  for (const profile of profiles ? children(profiles, "profile") : []) {
    const id = value(one(profile, "id")) ?? "default";
    if (!id) throw new UnsupportedPom("invalidPom");
    if (profileIds.has(id)) throw new UnsupportedPom("duplicate");
    profileIds.add(id);
    const element = propertyIn(profile);
    if (element) profiled.push({ profile: id, element });
  }
  return { direct, profiled };
}

export type DependencyCoordinate = {
  groupId: string;
  artifactId: string;
  type: string;
  classifier?: string;
};

// Maven's artifact handlers supply these classifiers when dependencies omit them.
const defaultDependencyClassifiers = new Map([
  ["test-jar", "tests"],
  ["ejb-client", "client"],
  ["java-source", "sources"],
  ["javadoc", "javadoc"],
]);

export function directDependencyLine(
  source: string,
  target: DependencyCoordinate,
) {
  try {
    const pom = parsePom(source);
    const defaultClassifier = defaultDependencyClassifiers.get(target.type);
    const possibleMatches = (element: Element) => {
      const group = one(element, "dependencies");
      if (!group) return [];
      return children(group, "dependency").flatMap((dependency) => {
        const artifact = one(dependency, "artifactId");
        const classifier =
          value(one(dependency, "classifier")) ?? defaultClassifier;
        const fields = [
          [value(one(dependency, "groupId")), target.groupId],
          [value(artifact), target.artifactId],
          [value(one(dependency, "type")) ?? "jar", target.type],
          [classifier || undefined, target.classifier],
        ];
        if (
          fields.some(
            ([actual, expected]) =>
              actual !== expected && !actual?.includes("${"),
          )
        )
          return [];
        return [
          {
            artifact,
            exact: fields.every(([actual, expected]) => actual === expected),
          },
        ];
      });
    };
    const direct = possibleMatches(pom.root);
    if (direct.length !== 1 || !direct[0].exact) return;
    const profiles = one(pom.root, "profiles");
    if (
      profiles &&
      children(profiles, "profile").some(
        (profile) => possibleMatches(profile).length,
      )
    )
      return;
    const { artifact } = direct[0];
    if (artifact) return pomPosition(source, pom, artifact).line;
  } catch (error) {
    if (!(error instanceof UnsupportedPom)) throw error;
  }
}

const treeSettings = new Set([
  "outputFile",
  "verbose",
  "includes",
  "excludes",
  "scope",
  "skip",
  "outputType",
  "tokens",
  "appendOutput",
  "outputEncoding",
]);

export function overridesTreeOutput(pom: Pom) {
  // Mojo parameters also resolve project properties outside the plugin configuration.
  if (
    pom.root
      .getElementsByTagName("properties")
      .some((properties) =>
        properties.children.some(
          ({ localName }) =>
            localName === "includes" ||
            localName === "excludes" ||
            localName === "scope",
        ),
      )
  )
    return true;
  function overrides(element: Element) {
    return one(element, "configuration")?.children.some((child) =>
      treeSettings.has(child.localName),
    );
  }
  return pom.root.getElementsByTagName("plugin").some((plugin) => {
    const artifact = value(one(plugin, "artifactId"));
    if (artifact !== "maven-dependency-plugin" && !artifact?.includes("${"))
      return false;
    if (overrides(plugin)) return true;
    const executions = one(plugin, "executions");
    return (
      executions &&
      children(executions, "execution").some((execution) => {
        const id = value(one(execution, "id"));
        return (
          (id === "default-cli" || id?.includes("${")) && overrides(execution)
        );
      })
    );
  });
}
