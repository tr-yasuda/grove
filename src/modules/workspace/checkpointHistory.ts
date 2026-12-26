import { git } from "../git/cli.ts";
import { snapshotFile } from "../git/diff.ts";
import { read } from "../git/files.ts";
import { revision, validatePath } from "../git/validation.ts";

const LFS_POINTER_MAX_BYTES = 1024;
const LFS_POINTER_VERSIONS = new Set([
  "version https://git-lfs.github.com/spec/v1",
  "version https://hawser.github.com/spec/v1",
  "version http://git-media.io/v/2",
]);
const TEXT_CONVERSION_ATTRIBUTES = new Set([
  "filter",
  "ident",
  "working-tree-encoding",
]);

export async function readCheckpointFile(
  cwd: string,
  rev: string,
  path: string,
) {
  const file = await snapshotFile(cwd, rev, path);
  if (isLfsPointer(file.text)) return { ...file, blocked: "lfs" as const };
  if (!file.exists || file.symlink) return { ...file, blocked: undefined };
  const transformed = await usesTextConversion(cwd, rev, path).catch(
    () => undefined,
  );
  const blocked =
    transformed === undefined
      ? "unchecked"
      : transformed
        ? "transformed"
        : undefined;
  return { ...file, blocked } as const;
}

export async function checkCheckpointReplacement(
  cwd: string,
  rev: string,
  path: string,
) {
  const transformed = await usesTextConversion(cwd, rev, path).catch(
    () => undefined,
  );
  return { transformed, disk: await read(cwd, path) };
}

async function usesTextConversion(cwd: string, rev: string, path: string) {
  validatePath(path);
  const attributes = await Promise.all(
    [[], [`--source=${revision(rev)}`]].map((source) =>
      git(cwd, [
        "--no-replace-objects",
        "check-attr",
        ...source,
        "-z",
        "--all",
        "--",
        path,
      ]),
    ),
  );
  // A custom driver can be named "unspecified" or "unset". Check whether
  // the attribute is present instead of interpreting those string values.
  return attributes.some((result) =>
    result
      .toString("latin1")
      .split("\0")
      .some(
        (field, index) =>
          index % 3 === 1 && TEXT_CONVERSION_ATTRIBUTES.has(field),
      ),
  );
}

function isLfsPointer(text: string) {
  if (Buffer.byteLength(text) >= LFS_POINTER_MAX_BYTES) return false;
  const lines = text.split(/\r?\n/).filter(Boolean);
  return (
    LFS_POINTER_VERSIONS.has(lines[0]) &&
    lines.some((line) => /^oid sha256:[a-f0-9]{64}$/.test(line)) &&
    lines.some((line) => /^size [0-9]+$/.test(line))
  );
}
