import { join, posix } from "node:path";
import type { Element } from "slimdom";
import {
  editorLines,
  fileTextVersion,
  type WorktreeLocation,
} from "../editor/location.ts";
import { checkoutEntryStat, read } from "../git/files.ts";
import { validatePath } from "../git/validation.ts";
import {
  isMavenModelExpression,
  mavenModelGetterPath,
} from "./modelExpressions.ts";
import {
  definesOrganizationField,
  parsePom,
  overridesTreeOutput,
  pomPosition,
  pomProperties,
  pomReferenceAt,
  UnsupportedPom,
  type Coordinates,
  type Pom,
} from "./pom.ts";

export const MAX_POM_BYTES = 256 * 1024;
const MAX_POM_CHAIN_FILES = 32;
const MAX_LOCAL_PATH_BYTES = 4096;
const MAX_DECLARATIONS = 100;

type DeclarationKind =
  | { kind: "parent" | "property" }
  | { kind: "profile"; profile: string };
export type MavenPomDeclaration = DeclarationKind & {
  name: string;
  location: WorktreeLocation;
};

type ParentBoundary =
  | "parentDisabled"
  | "parentOutside"
  | "parentUnavailable"
  | "unverifiedParent";

export type MavenPomResult =
  | {
      kind: "found";
      declarations: MavenPomDeclaration[];
      boundary?: ParentBoundary;
    }
  | {
      kind:
        | "noReference"
        | "modelExpression"
        | "stale"
        | "unreadable"
        | "invalidPom"
        | "unsupportedModel"
        | "doctype"
        | "duplicate"
        | "cycle"
        | "tooMany"
        | "missingProperty"
        | ParentBoundary;
    };

type PomFile = { path: string; source: string; version: string; pom: Pom };

async function readPom(cwd: string, path: string): Promise<PomFile> {
  const source = await read(cwd, path, MAX_POM_BYTES);
  return {
    path,
    source,
    version: fileTextVersion(source),
    pom: parsePom(source),
  };
}

function literalCoordinates(coords: {
  [Key in keyof Coordinates]: string | undefined;
}): coords is Coordinates {
  return (
    !!coords.groupId &&
    !!coords.artifactId &&
    !!coords.version &&
    /^[\w.-]+$/.test(coords.groupId) &&
    /^[\w.-]+$/.test(coords.artifactId) &&
    !/[\s{}$[\](),]/.test(coords.version)
  );
}

async function parentPath(cwd: string, childPath: string, value: string) {
  if (!value) return { kind: "parentDisabled" } as const;
  const relative = value.replaceAll("\\", "/");
  if (posix.isAbsolute(relative) || /^[a-z]:/i.test(relative))
    return { kind: "parentOutside" } as const;
  if (
    Buffer.byteLength(relative) > MAX_LOCAL_PATH_BYTES ||
    relative.includes("${") ||
    /[\r\n\t]/.test(relative)
  )
    return { kind: "unverifiedParent" } as const;
  const directory = posix.dirname(childPath);
  const parts = directory === "." ? [] : directory.split("/");
  try {
    for (const part of relative.split("/")) {
      if (!part) continue;
      if (part !== "." && part !== "..") {
        validatePath(part);
        parts.push(part);
        continue;
      }
      if (!parts.length) {
        if (part === "..") return { kind: "parentOutside" } as const;
        continue;
      }
      // Maven checks the filesystem before normalizing the related path.
      // Both "." and ".." must be applied from an existing real directory.
      const entry = await checkoutEntryStat(cwd, parts.join("/"));
      if (!entry?.isDirectory()) return { kind: "parentUnavailable" } as const;
      if (part === "..") parts.pop();
    }
    let path = parts.join("/") || "pom.xml";
    if (parts.length && (await checkoutEntryStat(cwd, path))?.isDirectory())
      path = posix.join(path, "pom.xml");
    const entry = await checkoutEntryStat(cwd, path);
    if (entry?.isFile() && entry.nlink === 1)
      return { kind: "path", path } as const;
  } catch {
    return { kind: "parentUnavailable" } as const;
  }
  return { kind: "parentUnavailable" } as const;
}

export async function findMavenPom(
  cwd: string,
  session: string,
  path: string,
  version: string,
  line: number,
  column: number,
): Promise<MavenPomResult> {
  if (posix.basename(path) !== "pom.xml") return { kind: "noReference" };
  try {
    const source = await read(cwd, path, MAX_POM_BYTES);
    if (fileTextVersion(source) !== version) return { kind: "stale" };
    const { value: row } = await editorLines(source, line).next();
    const offset = row && row.start + column - 1;
    if (!row || offset === undefined || column < 1 || offset >= row.end)
      return { kind: "noReference" };
    const pom = parsePom(source);
    const reference = pomReferenceAt(source, pom, offset);
    if (!reference) return { kind: "noReference" };
    let organizationField: "name" | "url" | undefined;
    if (
      reference.kind === "property" &&
      isMavenModelExpression(reference.name)
    ) {
      const getter = mavenModelGetterPath(reference.name);
      if (getter === "organization.name") organizationField = "name";
      else if (getter === "organization.url") organizationField = "url";
      else return { kind: "modelExpression" };
    }

    const chain: PomFile[] = [{ path, source, version, pom }];
    let boundary: ParentBoundary | undefined;
    for (
      let child = chain[0];
      child.pom.parent;
      child = chain[chain.length - 1]
    ) {
      const requested = child.pom.parent;
      if (!literalCoordinates(requested)) {
        boundary = "unverifiedParent";
        break;
      }
      const target = await parentPath(cwd, child.path, requested.relativePath);
      if (target.kind !== "path") {
        boundary = target.kind;
        break;
      }
      if (chain.length >= MAX_POM_CHAIN_FILES) return { kind: "tooMany" };
      if (chain.some((file) => file.path === target.path))
        return { kind: "cycle" };
      const parent = await readPom(cwd, target.path);
      const actual = parent.pom.coordinates;
      if (
        parent.pom.packaging !== "pom" ||
        actual.groupId !== requested.groupId ||
        actual.artifactId !== requested.artifactId ||
        actual.version !== requested.version
      ) {
        boundary = "unverifiedParent";
        break;
      }
      if (
        chain.some(
          ({ pom: { coordinates } }) =>
            coordinates.groupId === actual.groupId &&
            coordinates.artifactId === actual.artifactId &&
            coordinates.version === actual.version,
        )
      )
        return { kind: "cycle" };
      chain.push(parent);
    }

    // Maven falls back to the property only when the inherited model lacks the field.
    if (
      organizationField &&
      (boundary ||
        chain.some(({ pom }) =>
          definesOrganizationField(pom, organizationField),
        ))
    )
      return { kind: "modelExpression" };

    const chainVersion = fileTextVersion(
      JSON.stringify([
        chain.map((file) => [file.path, file.version]),
        boundary,
      ]),
    );
    function declaration(
      file: PomFile,
      element: Element,
      name: string,
      kind: DeclarationKind,
    ): MavenPomDeclaration {
      return {
        ...kind,
        name,
        location: {
          session,
          path: file.path,
          ...pomPosition(file.source, file.pom, element),
          version: file.version,
          sourceFile: { path, version },
          mavenPomReference: { line, column, chainVersion },
        },
      };
    }

    if (reference.kind === "parent") {
      const parent = chain[1];
      if (!parent) return { kind: boundary ?? "unverifiedParent" };
      const { groupId, artifactId, version } = reference.parent;
      return {
        kind: "found",
        declarations: [
          declaration(
            parent,
            parent.pom.root,
            [groupId, artifactId, version].join(":"),
            { kind: "parent" },
          ),
        ],
      };
    }

    let direct: MavenPomDeclaration | undefined;
    const profiles: MavenPomDeclaration[] = [];
    for (const file of chain) {
      const properties = pomProperties(file.pom, reference.name);
      if (!direct && properties.direct)
        direct = declaration(file, properties.direct, reference.name, {
          kind: "property",
        });
      if (
        profiles.length + properties.profiled.length + Number(!!direct) >
        MAX_DECLARATIONS
      )
        return { kind: "tooMany" };
      for (const { profile, element } of properties.profiled)
        profiles.push(
          declaration(file, element, reference.name, {
            kind: "profile",
            profile,
          }),
        );
    }
    if (direct || profiles.length)
      return {
        kind: "found",
        declarations: direct ? [direct, ...profiles] : profiles,
        boundary,
      };
    return { kind: boundary ?? "missingProperty" };
  } catch (error) {
    return {
      kind: error instanceof UnsupportedPom ? error.reason : "unreadable",
    };
  }
}

export async function matchesMavenPomLocation(
  cwd: string,
  location: WorktreeLocation,
) {
  const { sourceFile, mavenPomReference } = location;
  if (!sourceFile || !mavenPomReference || !location.version) return false;
  const current = await findMavenPom(
    cwd,
    location.session,
    sourceFile.path,
    sourceFile.version,
    mavenPomReference.line,
    mavenPomReference.column,
  );
  return (
    current.kind === "found" &&
    current.declarations.some(
      ({ location: target }) =>
        target.path === location.path &&
        target.version === location.version &&
        target.line === location.line &&
        target.column === location.column &&
        target.mavenPomReference?.chainVersion ===
          mavenPomReference.chainVersion,
    )
  );
}

// Maven applies plugin configuration from the project ahead of the CLI's outputFile property.
export async function checkDependencyOutput(cwd: string, modulePath?: string) {
  const base = await checkMavenArguments(cwd, modulePath);
  let path = modulePath ? modulePath + "/pom.xml" : "pom.xml";
  const checked = new Set<string>();
  for (;;) {
    if (checked.has(path) || checked.size >= MAX_POM_CHAIN_FILES)
      throw Error("親 POM の出力設定を確認できません。");
    checked.add(path);
    const { pom } = await readPom(cwd, path);
    if (overridesTreeOutput(pom))
      throw Error(
        "maven-dependency-plugin の設定が出力先（outputFile）やツリーの内容を変更するため起動しませんでした。",
      );
    if (!pom.parent) return base;
    const next = await parentPath(cwd, path, pom.parent.relativePath);
    if (next.kind !== "path") return base;
    path = next.path;
  }
}

// Maven reads project arguments before launching the goal. Additional goals,
// file redirection and dependency filters can change both outputs and inputs.
async function checkMavenArguments(cwd: string, modulePath = ".") {
  for (const name of [
    "MAVEN_OPTS",
    "JAVA_TOOL_OPTIONS",
    "_JAVA_OPTIONS",
    "JDK_JAVA_OPTIONS",
  ]) {
    checkJvmOptions(name, process.env[name] ?? "");
  }
  let base: string | undefined;
  for (let directory = modulePath; ; directory = posix.dirname(directory)) {
    const folder = posix.join(directory, ".mvn");
    const entry = await checkoutEntryStat(cwd, folder);
    if (entry) {
      if (!entry.isDirectory()) throw Error(folder + " を確認できません。");
      base ??= join(cwd, directory);
      const jvm = folder + "/jvm.config";
      if (await checkoutEntryStat(cwd, jvm))
        checkJvmOptions(jvm, await read(cwd, jvm, MAX_POM_BYTES));
      const config = folder + "/maven.config";
      if (await checkoutEntryStat(cwd, config)) {
        const options = await read(cwd, config, MAX_POM_BYTES);
        for (const line of options.split(/\r?\n/)) {
          if (!line.trim() || line.startsWith("#")) continue;
          if (
            !/^(?:-B|--batch-mode|-o|--offline|-ntp|--no-transfer-progress|-q|--quiet|-e|--errors|-V|--show-version|-P[\w.,!-]+|-D(?:skipTests|maven.test.skip)(?:=true)?)$/.test(
              line.trim(),
            )
          )
            throw Error(
              config + " に依存ツリーの実行時に確認できない引数があります。",
            );
        }
      }
    }
    if (directory === ".") return base ?? join(cwd, modulePath);
  }
}

function checkJvmOptions(name: string, options: string) {
  if (
    /-D(?:includes|excludes|scope|maven\.multiModuleProjectDirectory)(?:[=\s"']|$)/.test(
      options,
    )
  )
    throw Error(
      name + " の JVM 設定が依存ツリーの対象を変更するため起動しませんでした。",
    );
}
