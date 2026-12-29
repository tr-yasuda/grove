import { createHash } from "node:crypto";
import { constants, existsSync, lstatSync } from "node:fs";
import { access, lstat, opendir, realpath } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { parseXmlDocument, type Element } from "slimdom";
import {
  checkedRegularFile,
  checkoutEntryStat,
  fileIdentity,
  readCheckedBytes,
  sameVersion,
} from "../git/files.ts";
import { javaRuntime, javaWorktreeIdentity } from "../java/runTarget.ts";
import type { QuarkusDevFailure } from "./contract.ts";

const MAX_POM_BYTES = 512 * 1024;
const MAX_MAVEN_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_MAVEN_ENTRIES = 128;

export class QuarkusDevTargetError extends Error {
  readonly kind: QuarkusDevFailure;

  constructor(kind: QuarkusDevFailure) {
    super(kind);
    this.kind = kind;
  }
}

function children(node: Element, name: string): Element[] {
  return Array.from(node.children).filter(
    (child) =>
      child.localName === name && child.namespaceURI === node.namespaceURI,
  );
}

function quarkusPom(source: string) {
  if (source.includes("<!DOCTYPE")) return false;
  const project = parseXmlDocument(source).documentElement;
  if (
    project?.localName !== "project" ||
    (project.namespaceURI !== null &&
      project.namespaceURI !== "http://maven.apache.org/POM/4.0.0")
  )
    return false;
  for (const parent of children(project, "parent")) {
    const relative = children(parent, "relativePath")[0];
    if (!relative || relative.textContent?.trim() !== "")
      throw new QuarkusDevTargetError("parentPom");
  }
  const profiles = children(project, "profiles").flatMap((group) =>
    children(group, "profile"),
  );
  if (
    [project, ...profiles].some((section) =>
      children(section, "modules").some(
        (group) => children(group, "module").length !== 0,
      ),
    )
  )
    return false;
  const plugins = children(project, "build")
    .flatMap((build) => children(build, "plugins"))
    .flatMap((group) => children(group, "plugin"));
  const properties = children(project, "properties");
  return plugins.some((plugin) => {
    const artifact = children(plugin, "artifactId")[0]?.textContent;
    if (artifact?.trim() !== "quarkus-maven-plugin") return false;
    let group = children(plugin, "groupId")[0]?.textContent?.trim() ?? "";
    const property = /^\$\{([\w.-]+)\}$/.exec(group)?.[1];
    if (property)
      group =
        properties
          .flatMap((section) => children(section, property))[0]
          ?.textContent?.trim() ?? "";
    return ["io.quarkus", "io.quarkus.platform"].includes(group);
  });
}

async function readInput(cwd: string, path: string, limit: number) {
  const target = await checkedRegularFile(cwd, path);
  if (target.stat.size > limit) throw Error("Maven input exceeds its limit");
  const bytes = await readCheckedBytes(target);
  const current = await checkedRegularFile(cwd, path);
  if (!sameVersion(current.stat, target.stat))
    throw Error("Maven input changed");
  return {
    path,
    identity: fileIdentity(target.stat),
    digest: createHash("sha256").update(bytes).digest("hex"),
    bytes,
  };
}

async function mavenConfiguration(cwd: string) {
  const inputs: MavenInput[] = [];
  async function visit(path: string) {
    if (inputs.length >= MAX_MAVEN_ENTRIES)
      throw Error("Too many Maven inputs");
    const stat = await checkoutEntryStat(cwd, path);
    if (!stat) throw Error("Missing Maven input");
    if (!stat.isDirectory()) {
      if (path === ".mvn") throw Error("Expected a .mvn directory");
      const { identity, digest } = await readInput(
        cwd,
        path,
        MAX_MAVEN_INPUT_BYTES,
      );
      inputs.push({ path, identity, digest });
      return;
    }
    const directory = join(cwd, path);
    if ((await realpath(directory)) !== directory)
      throw Error("Linked Maven input");
    const identity = fileIdentity(stat);
    inputs.push({ path, identity });
    for await (const entry of await opendir(directory))
      await visit(join(path, entry.name));
    const current = await checkoutEntryStat(cwd, path);
    if (!current || fileIdentity(current) !== identity)
      throw Error("Maven directory changed");
  }

  if (await checkoutEntryStat(cwd, ".mvn")) await visit(".mvn");
  return inputs.sort((left, right) => left.path.localeCompare(right.path));
}

async function installedMaven(searchPath: string[]) {
  for (const directory of searchPath) {
    try {
      const executable = await realpath(join(directory, "mvn"));
      await access(executable, constants.X_OK);
      const stat = await lstat(executable);
      if (stat.isFile()) return { executable, version: fileIdentity(stat) };
    } catch {
      continue;
    }
  }
  throw new QuarkusDevTargetError("maven");
}

export async function quarkusDevTarget(cwd: string) {
  if (process.platform !== "linux") throw new QuarkusDevTargetError("platform");
  const worktree = javaWorktreeIdentity(cwd);
  let pom: Awaited<ReturnType<typeof readInput>>;
  try {
    pom = await readInput(cwd, "pom.xml", MAX_POM_BYTES);
    if (!quarkusPom(pom.bytes.toString("utf8")))
      throw Error("Not a Quarkus POM");
  } catch (error) {
    if (error instanceof QuarkusDevTargetError) throw error;
    throw new QuarkusDevTargetError("pom");
  }

  let inputs: MavenInput[];
  try {
    inputs = [
      { path: pom.path, identity: pom.identity, digest: pom.digest },
      ...(await mavenConfiguration(cwd)),
    ];
  } catch {
    throw new QuarkusDevTargetError("inputs");
  }
  const path = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  let launcher: { executable: string; version: string };
  if (await checkoutEntryStat(cwd, "mvnw")) {
    const executable = join(cwd, "mvnw");
    try {
      const { identity, digest } = await readInput(
        cwd,
        "mvnw",
        MAX_MAVEN_INPUT_BYTES,
      );
      await access(executable, constants.X_OK);
      inputs.push({ path: "mvnw", identity, digest });
      launcher = { executable, version: identity };
    } catch {
      throw new QuarkusDevTargetError("maven");
    }
  } else {
    launcher = await installedMaven(path);
  }
  const java = javaRuntime(["jdk.compiler"]);
  if (!java) throw new QuarkusDevTargetError("jdk");
  verifyMavenInputs(cwd, worktree, inputs);
  return { cwd, worktree, launcher, java, inputs, path };
}

type MavenInput = { path: string; identity: string; digest?: string };

function verifyMavenInputs(
  cwd: string,
  worktree: string,
  inputs: MavenInput[],
) {
  try {
    if (javaWorktreeIdentity(cwd) !== worktree) throw Error("Worktree changed");
    for (const optional of ["mvnw", ".mvn"]) {
      if (
        existsSync(join(cwd, optional)) !==
        inputs.some(({ path }) => path === optional)
      )
        throw Error("Maven input added or removed");
    }
    for (const input of inputs) {
      if (fileIdentity(lstatSync(join(cwd, input.path))) !== input.identity)
        throw Error("Maven input changed");
    }
  } catch {
    throw new QuarkusDevTargetError("changed");
  }
}

export type QuarkusDevTarget = Awaited<ReturnType<typeof quarkusDevTarget>>;

export function quarkusDevArgs(cwd: string, repository: string) {
  return [
    "--batch-mode",
    "--no-transfer-progress",
    "--non-recursive",
    "--file",
    join(cwd, "pom.xml"),
    "-Dstyle.color=never",
    `-Dmaven.repo.local=${repository}`,
    "-Ddebug=false",
    "-Dquarkus.http.host=127.0.0.1",
    "-Dquarkus.management.host=127.0.0.1",
    "-Dquarkus.devservices.enabled=false",
    "-Dquarkus.analytics.disabled=true",
    "-Dquarkus.console.enabled=false",
    "quarkus:dev",
  ];
}
