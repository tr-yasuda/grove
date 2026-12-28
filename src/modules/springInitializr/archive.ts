import { posix } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { entries } from "tar";

const decompress = promisify(gunzip);
// Read the bounded, validated archive before creating a visible project directory.
const MAX_EXPANDED_BYTES = 16 * 1024 * 1024;
const MAX_STARTER_ENTRIES = 512;
const MAX_ENTRY_PATH_LENGTH = 512;

type StarterEntry = { path: string; body?: Uint8Array };

export async function readSpringArchive(archive: Buffer) {
  const expanded = await decompress(archive, {
    maxOutputLength: MAX_EXPANDED_BYTES,
  });
  const paths = new Map<string, StarterEntry>();
  for await (const entry of entries(expanded, { strict: true })) {
    const directory = entry.type === "Directory";
    const path = directory ? entry.path.replace(/\/$/, "") : entry.path;
    const invalidComponent = path
      .split("/")
      .some(
        (component) =>
          !/^[\w.-]+$/.test(component) ||
          component === "." ||
          component === ".." ||
          component.toLowerCase() === ".git",
      );
    const key = path.toLowerCase();
    if (
      (!directory && entry.type !== "File") ||
      (directory && entry.size !== 0) ||
      invalidComponent ||
      path.length > MAX_ENTRY_PATH_LENGTH ||
      paths.size >= MAX_STARTER_ENTRIES ||
      paths.has(key)
    )
      throw Error("Unexpected Spring Initializr archive entry.");
    paths.set(key, directory ? { path } : { path, body: await entry.bytes() });
  }

  const generated = [...paths.values()];
  const hasPom = generated.some(
    ({ path, body }) => path === "pom.xml" && body?.byteLength,
  );
  const hasWrapper = generated.some(
    ({ path, body }) => path === "mvnw" && body?.byteLength,
  );
  const hasJava = generated.some(
    ({ path, body }) =>
      body?.byteLength &&
      path.startsWith("src/main/java/") &&
      path.endsWith(".java"),
  );
  if (!hasPom || !hasWrapper || !hasJava)
    throw Error("Spring Initializr did not return a Maven Java project.");

  for (const { path } of generated) {
    let parent = posix.dirname(path);
    while (parent !== ".") {
      const key = parent.toLowerCase();
      const previous = paths.get(key);
      if (previous && (previous.path !== parent || previous.body))
        throw Error("Conflicting Spring Initializr archive paths.");
      if (!previous) {
        if (paths.size >= MAX_STARTER_ENTRIES)
          throw Error("Spring Initializr archive has too many paths.");
        paths.set(key, { path: parent });
      }
      parent = posix.dirname(parent);
    }
  }

  // A parent sorts before every child with the same full path prefix.
  return [...paths.values()].sort((left, right) =>
    left.path < right.path ? -1 : 1,
  );
}
