import { createHash } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
  checkedRegularFile,
  fileIdentity,
  readCheckedBytes,
} from "../git/files.ts";
import { validatePath } from "../git/validation.ts";
import { eclipseClassSource } from "./eclipseClassSource.ts";

// The approval check holds the worktree lock. Bound directory fan-out as well
// as file reads, including projects with many source-specific outputs.
const MAX_ENTRIES = 8192;
const MAX_DEPTH = 64;
const MAX_BYTES = 64 * 1024 * 1024;

export type SourceRoot = { path: string; output: string };

export async function inspectBuildFiles(
  root: string,
  sources: SourceRoot[],
  outputs: string[],
) {
  let remainingEntries = MAX_ENTRIES;
  let remainingBytes = MAX_BYTES;
  const inputs = new Map<string, string>();
  let resourceBytes = 0;
  const resources = new Set<string>();
  const javaFiles = new Set<string>();
  const files = new Map<string, string>();
  const versions = new Map<string, string>();
  async function scan(
    path: string,
    depth: number,
    result: Map<string, string>,
  ) {
    if (depth > MAX_DEPTH || --remainingEntries < 0)
      throw Error("Eclipse project exceeds scan limits");
    const stat = await lstat(path);
    result.set(path, fileIdentity(stat));
    if (stat.isDirectory()) {
      for await (const entry of await opendir(path)) {
        if (/^\.(?:git|project|classpath|settings)$/i.test(entry.name))
          throw Error("Nested Eclipse project metadata");
        await scan(join(path, entry.name), depth + 1, result);
      }
    } else if (!stat.isFile() || stat.nlink !== 1)
      throw Error("Linked Eclipse project entry");
    else if (result === inputs && path.endsWith(".java")) javaFiles.add(path);
    else if (result === inputs && !path.endsWith(".class")) {
      resourceBytes += stat.size;
      resources.add(path);
    }
  }
  async function directory(path: string, result: Map<string, string>) {
    validatePath(path);
    let parent = root;
    for (const name of path.split("/")) {
      parent = join(parent, name);
      const stat = await lstat(parent).catch((error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return undefined;
        throw error;
      });
      if (!stat) return false;
      if (!stat.isDirectory()) throw Error("Invalid Eclipse directory");
    }
    await scan(parent, 0, result);
    return true;
  }
  for (const source of sources) {
    if (!(await directory(source.path, inputs)))
      throw Error("Missing source root");
  }
  let empty = true;
  for (const output of outputs) {
    if (/[\\:\p{C}]/u.test(output)) throw Error("Invalid Eclipse output path");
    const entries = new Map<string, string>();
    if (!(await directory(output, entries))) continue;
    if (entries.size > 1) empty = false;
    for (const [path, version] of entries) {
      versions.set(path, version);
      if (path !== join(root, output)) files.set(path, output);
    }
  }
  function version(entries: Map<string, string>) {
    return createHash("sha256")
      .update(
        JSON.stringify(
          [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        ),
      )
      .digest("hex");
  }
  async function read(path: string, expected: string) {
    const target = await checkedRegularFile(root, relative(root, path));
    remainingBytes -= target.stat.size;
    if (remainingBytes < 0 || fileIdentity(target.stat) !== expected)
      throw Error("Eclipse file changed or exceeds limit");
    return readCheckedBytes(target);
  }
  async function snapshotResources() {
    const hashes = new Map<string, string>();
    for (const path of resources) {
      const bytes = await read(path, inputs.get(path)!);
      hashes.set(path, createHash("sha256").update(bytes).digest("hex"));
    }
    return hashes;
  }
  async function reusable(before: ReadonlyMap<string, string>) {
    for (const [file, output] of files) {
      if ((await lstat(file)).isDirectory()) continue;
      const suffix = relative(join(root, output), file);
      const bytes = await read(file, versions.get(file)!);
      if (suffix.endsWith(".class")) {
        const origin = eclipseClassSource(bytes);
        if (
          !origin ||
          `${origin.internalName}.class` !== suffix ||
          !sources.some(
            (source) =>
              source.output === output &&
              javaFiles.has(
                join(root, source.path, dirname(suffix), origin.sourceFile),
              ),
          )
        )
          return false;
        continue;
      }
      let matched = false;
      const digest = createHash("sha256").update(bytes).digest("hex");
      for (const source of sources) {
        if (source.output !== output) continue;
        const original = join(root, source.path, suffix);
        const input = inputs.get(original);
        if (
          input &&
          resources.has(original) &&
          (before.get(original) === digest ||
            bytes.equals(await read(original, input)))
        ) {
          matched = true;
          break;
        }
      }
      if (!matched) return false;
    }
    return true;
  }
  return {
    empty,
    outputVersion: version(versions),
    inputVersion: version(inputs),
    sourcePaths: createHash("sha256")
      .update(JSON.stringify([...javaFiles].sort()))
      .digest("hex"),
    resourcesTooLarge: resourceBytes > MAX_BYTES,
    snapshotResources,
    reusable,
  };
}
