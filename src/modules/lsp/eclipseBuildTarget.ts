import { inspectBuildFiles, type SourceRoot } from "./eclipseBuildFiles.ts";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { checked, fileIdentity, readCheckedBytes } from "../git/files.ts";
import { text, validatePath } from "../git/validation.ts";

const MAX_ECLIPSE_BUILD_FILE_BYTES = 256 * 1024;
const javaNature = "org.eclipse.jdt.core.javanature";
const jreContainer = "org.eclipse.jdt.launching.JRE_CONTAINER";
const description = z.object({
  projectDescription: z.object({
    buildSpec: z
      .object({
        buildCommand: z.array(
          z.object({ name: z.string(), triggers: z.string().optional() }),
        ),
      })
      .optional(),
    linkedResources: z.unknown().optional(),
    projects: z.unknown().optional(),
  }),
});
const classpath = z.object({
  classpath: z.object({
    classpathentry: z.array(
      z.object({
        kind: z.string(),
        path: z.string(),
        output: z.string().optional(),
        including: z.string().optional(),
        excluding: z.string().optional(),
      }),
    ),
  }),
});
const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseTagValue: false,
  trimValues: false,
  isArray: (_name, xmlPath) =>
    xmlPath === "projectDescription.buildSpec.buildCommand" ||
    xmlPath === "classpath.classpathentry",
});
const projectReply = z.object({ projectRoot: z.string().max(4096) });

export const eclipseBuildSettingKeys = [
  "org.eclipse.jdt.ls.core.natureIds",
  "org.eclipse.jdt.ls.core.outputPath",
  "org.eclipse.jdt.ls.core.classpathEntries",
  "org.eclipse.jdt.core.compiler.processAnnotations",
] as const;

const [natureKey, outputKey, entriesKey, annotationsKey] =
  eclipseBuildSettingKeys;
const projectSettings = z.object({
  [natureKey]: z.array(z.string()),
  [outputKey]: z.string(),
  [entriesKey]: z.array(
    z.object({
      kind: z.int(),
      path: z.string(),
      output: z.string().optional(),
    }),
  ),
  [annotationsKey]: z.string(),
});

export type EclipseBuildRestrictionReason =
  | "eclipseLinks"
  | "eclipseReferences"
  | "eclipseBuilder"
  | "eclipseResources"
  | "eclipseClasspath"
  | "eclipseOutput"
  | "eclipseExistingOutputs"
  | "eclipseReload"
  | "eclipseAnnotations";

export class EclipseBuildRestriction extends Error {
  readonly reason: EclipseBuildRestrictionReason;
  constructor(reason: EclipseBuildRestrictionReason) {
    super(reason);
    this.reason = reason;
  }
}

async function buildFile(cwd: string, path: string, readyAt: number) {
  const target = await checked(cwd, path);
  if (Math.floor(target.stat.ctimeMs) > readyAt)
    throw new EclipseBuildRestriction("eclipseReload");
  if (target.stat.size > MAX_ECLIPSE_BUILD_FILE_BYTES)
    throw Error("Eclipse build metadata is too large");
  const body = text(await readCheckedBytes(target)).replace(/^\uFEFF/, "");
  if (body.includes("<!DOCTYPE") || XMLValidator.validate(body) !== true)
    throw Error("Invalid Eclipse build metadata");
  const value: unknown = xml.parse(body);
  return { value, version: fileIdentity(target.stat) };
}

export function eclipseProjectPath(reply: unknown, cwd: string, file: string) {
  const uri = new URL(projectReply.parse(reply).projectRoot);
  if (uri.hostname || uri.search || uri.hash)
    throw Error("Invalid project URI");
  const root = fileURLToPath(uri);
  const project = relative(cwd, root);
  if (project) validatePath(project);
  validatePath(relative(root, file));
  return project;
}

function hasEntries(section: unknown) {
  return (
    section !== undefined && !(typeof section === "string" && !section.trim())
  );
}

function inside(path: string, directory: string) {
  const entry = relative(directory, path);
  return !isAbsolute(entry) && entry !== ".." && !entry.startsWith("../");
}

export async function eclipseBuildTarget(
  cwd: string,
  project: string,
  readyAt: number,
  file: string,
) {
  const [projectFile, entriesFile] = await Promise.all([
    buildFile(cwd, join(project, ".project"), readyAt),
    buildFile(cwd, join(project, ".classpath"), readyAt),
  ]);
  const { buildSpec, linkedResources, projects } = description.parse(
    projectFile.value,
  ).projectDescription;
  if (hasEntries(linkedResources))
    throw new EclipseBuildRestriction("eclipseLinks");
  if (hasEntries(projects))
    throw new EclipseBuildRestriction("eclipseReferences");
  const builders = buildSpec?.buildCommand ?? [];
  if (
    builders.length !== 1 ||
    builders[0]?.name.trim() !== "org.eclipse.jdt.core.javabuilder" ||
    builders[0]?.triggers !== undefined
  )
    throw new EclipseBuildRestriction("eclipseBuilder");
  const { classpathentry } = classpath.parse(entriesFile.value).classpath;
  const defaultOutput = classpathentry.filter(({ kind }) => kind === "output");
  if (defaultOutput.length !== 1)
    throw new EclipseBuildRestriction("eclipseOutput");
  const defaultOutputPath = defaultOutput[0]!.path;
  const outputPaths = new Set([defaultOutputPath]);
  const root = join(cwd, project);
  const document = join(cwd, file);
  const sources: SourceRoot[] = [];
  let confirmedSource = false;
  for (const { kind, path, output, including, excluding } of classpathentry) {
    if (kind === "src") {
      if (path.startsWith("/"))
        throw new EclipseBuildRestriction("eclipseReferences");
      if (path) validatePath(path);
      const source = join(root, path);
      sources.push({ path, output: output ?? defaultOutputPath });
      if (including?.trim() || excluding?.trim())
        throw new EclipseBuildRestriction("eclipseClasspath");
      if (inside(document, source)) confirmedSource = true;
      if (output !== undefined) outputPaths.add(output);
    } else if (kind === "con") {
      if (path !== jreContainer && !path.startsWith(jreContainer + "/"))
        throw new EclipseBuildRestriction("eclipseClasspath");
    } else if (kind !== "lib" && kind !== "output")
      throw new EclipseBuildRestriction("eclipseClasspath");
  }
  if (!confirmedSource) throw new EclipseBuildRestriction("eclipseClasspath");
  const directories = [...outputPaths].sort();
  for (const output of directories) {
    const destination = join(root, output);
    for (const { path } of sources) {
      const source = join(root, path);
      if (inside(destination, source) || inside(source, destination))
        throw new EclipseBuildRestriction("eclipseOutput");
    }
  }
  const files = await inspectBuildFiles(root, sources, directories).catch(
    () => {
      throw new EclipseBuildRestriction("eclipseOutput");
    },
  );
  if (files.resourcesTooLarge)
    throw new EclipseBuildRestriction("eclipseResources");
  return {
    project: project || ".",
    root,
    document,
    defaultOutput: join(root, defaultOutputPath),
    outputs: directories.map((output) => join(project, output)),
    outputEmpty: files.empty,
    outputVersion: files.outputVersion,
    snapshotResources: files.snapshotResources,
    reusable: files.reusable,
    inputVersion: files.inputVersion,
    projectVersion: [
      projectFile.version,
      entriesFile.version,
      files.sourcePaths,
    ].join(":"),
  };
}
type EclipseBuildTarget = Awaited<ReturnType<typeof eclipseBuildTarget>>;

export function confirmEclipseBuildSettings(
  target: EclipseBuildTarget,
  cwd: string,
  response: unknown,
) {
  const settings = projectSettings.parse(response);
  const natures = settings[natureKey];
  if (natures.length !== 1 || natures[0] !== javaNature)
    throw new EclipseBuildRestriction("eclipseBuilder");
  if (settings[annotationsKey] !== "disabled")
    throw new EclipseBuildRestriction("eclipseAnnotations");
  const outputs = new Set([settings[outputKey]]);
  let confirmedSource = false;
  // These are IClasspathEntry's CPE_LIBRARY, CPE_PROJECT and CPE_SOURCE values.
  for (const { kind, path, output } of settings[entriesKey]) {
    if (kind === 2) throw new EclipseBuildRestriction("eclipseReferences");
    if (kind === 3) {
      validatePath(relative(target.root, path));
      if (inside(target.document, path)) confirmedSource = true;
      for (const directory of target.outputs) {
        const destination = join(cwd, directory);
        if (inside(destination, path) || inside(path, destination))
          throw new EclipseBuildRestriction("eclipseOutput");
      }
      if (output !== undefined) outputs.add(output);
    } else if (kind !== 1)
      throw new EclipseBuildRestriction("eclipseClasspath");
  }
  if (
    !confirmedSource ||
    settings[outputKey] !== target.defaultOutput ||
    outputs.size !== target.outputs.length ||
    target.outputs.some((output) => !outputs.has(join(cwd, output)))
  )
    throw new EclipseBuildRestriction("eclipseReload");
}
