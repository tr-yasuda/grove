import { statIfPresent } from "../../platform/statIfPresent.ts";
import { basename, dirname, join } from "node:path";
import { checked, readCheckedBytes } from "../git/files.ts";
import { assertEditorSize, text } from "../git/validation.ts";
import {
  collectProperties,
  decodeSpringMetadata,
  type SpringProperty,
} from "./springMetadataDocument.ts";

const metadataFilename = "spring-configuration-metadata.json";
export type SpringConfiguration =
  | { kind: "ready"; properties: SpringProperty[] }
  | { kind: "missing" | "unavailable" };

function buildDefinitions(cwd: string, directory: string) {
  const exists = (name: string) =>
    statIfPresent(join(cwd, directory, name))?.isFile();
  return {
    maven: exists("pom.xml"),
    gradle: exists("build.gradle") || exists("build.gradle.kts"),
  };
}

function moduleDirectory(cwd: string, applicationDirectory: string) {
  let directory = applicationDirectory;
  for (;;) {
    const definitions = buildDefinitions(cwd, directory);
    if (definitions.maven || definitions.gradle) return directory;
    if (directory === ".") return applicationDirectory;
    directory = dirname(directory);
  }
}

function metadataPaths(cwd: string, path: string) {
  const source = Array.from(
    path.matchAll(/(?:^|\/)src\/(main|test)\/resources\//g),
  ).at(-1);
  const module = source
    ? path.slice(0, source.index)
    : moduleDirectory(cwd, dirname(path));
  const { maven, gradle } = buildDefinitions(cwd, module);
  const sourceSets = source?.[1] === "test" ? ["main", "test"] : ["main"];
  const declaredMetadataFiles = sourceSets.flatMap((sourceSet) => {
    const output = sourceSet === "test" ? "test-classes" : "classes";
    const directories = [];
    if (!gradle || maven) directories.push(join("target", output));
    if (!maven || gradle) {
      directories.push(
        join("build", "resources", sourceSet),
        join("build", "classes", "java", sourceSet),
        join("build", "classes", "kotlin", sourceSet),
        join("build", "tmp", "kapt3", "classes", sourceSet),
      );
    }
    directories.push(join("src", sourceSet, "resources"));
    return directories.map((directory) =>
      join(module, directory, "META-INF", metadataFilename),
    );
  });
  const additionalName = "additional-" + metadataFilename;
  return [
    join(module, "META-INF", metadataFilename),
    ...declaredMetadataFiles,
    join(module, "META-INF", additionalName),
    ...sourceSets.map((sourceSet) =>
      join(module, "src", sourceSet, "resources", "META-INF", additionalName),
    ),
  ];
}

export async function readSpringConfiguration(
  cwd: string,
  path: string,
): Promise<SpringConfiguration> {
  if (!/^application[^/]*\.properties$/.test(basename(path)))
    return { kind: "missing" };
  try {
    await checked(cwd, path);
    const documents = [];
    let bytesRead = 0;
    for (const candidate of metadataPaths(cwd, path)) {
      const metadataFile = await checked(cwd, candidate).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return undefined;
          throw error;
        },
      );
      if (!metadataFile) continue;

      bytesRead += metadataFile.stat.size;
      assertEditorSize(bytesRead);
      const content = text(await readCheckedBytes(metadataFile));
      documents.push({
        ...decodeSpringMetadata(content),
        additional: basename(candidate).startsWith("additional-"),
      });
    }
    if (!documents.length) return { kind: "missing" };
    return { kind: "ready", properties: collectProperties(documents) };
  } catch {
    return { kind: "unavailable" };
  }
}
