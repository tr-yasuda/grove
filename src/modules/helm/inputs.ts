import { lstat, opendir, realpath, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { dirname, join, posix } from "node:path";
import { readCheckedBytes, sameVersion } from "../git/files.ts";
import { gitReadLocalPreview } from "../git/cli.ts";
import { pathFields } from "../git/pathFields.ts";
import { revision, utf8, validatePath } from "../git/validation.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import { ignoredHelmDirectories } from "./ignoreDirectories.ts";
import type {
  HelmReviewRequest,
  HelmReviewResult,
  HelmReviewSide,
} from "./contract.ts";

const MAX_FILES = 256;
const MAX_ENTRIES = 1024;
const MAX_TREE_LIST_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;

type InputFailure =
  | Extract<HelmReviewResult, { side: HelmReviewSide }>["kind"]
  | "limited";

export class HelmInputError extends Error {
  readonly kind: InputFailure;
  readonly side: HelmReviewSide;

  constructor(kind: InputFailure, side: HelmReviewSide) {
    super(kind);
    this.kind = kind;
    this.side = side;
  }
}

export type HelmInputFile = { path: string; bytes: Buffer };

function bundle(side: HelmReviewSide, request: HelmReviewRequest) {
  const files: HelmInputFile[] = [];
  let totalBytes = 0;
  function reserve(size: number, copies = 1) {
    totalBytes += size * copies;
    if (files.length + copies > MAX_FILES || totalBytes > MAX_SNAPSHOT_BYTES)
      throw new HelmInputError("limited", side);
  }
  function addChart(path: string, bytes: Buffer) {
    files.push({ path: posix.join("/input/chart", path), bytes });
  }
  function addValue(index: number, bytes: Buffer) {
    files.push({ path: `/input/value-${index}.yaml`, bytes });
  }
  function finish() {
    if (!files.some((file) => file.path === "/input/chart/Chart.yaml"))
      throw new HelmInputError("chartMissing", side);
    if (
      request.values.some(
        (_, index) =>
          !files.some((file) => file.path === `/input/value-${index}.yaml`),
      )
    )
      throw new HelmInputError("valuesMissing", side);
    return files;
  }
  return { reserve, addChart, addValue, finish };
}

export async function helmBaseInputs(
  cwd: string,
  base: string,
  request: HelmReviewRequest,
  signal: AbortSignal,
) {
  const side = "base";
  const chart = posix.dirname(request.chart);
  const snapshot = bundle(side, request);
  const listing = await gitReadLocalPreview(
    cwd,
    ["ls-tree", "-rlz", revision(base), "--", chart, ...request.values],
    MAX_TREE_LIST_BYTES,
    signal,
  );
  if (listing.truncated) throw new HelmInputError("limited", side);

  const entries = pathFields(listing.stdout).map((row) => {
    if (typeof row !== "string") throw new HelmInputError("unsafeInput", side);
    const separator = row.indexOf("\t");
    const header =
      /^(\d{6}) (blob|commit) ([0-9a-f]{40}|[0-9a-f]{64}) +([0-9]+|-)$/.exec(
        row.slice(0, separator),
      );
    if (separator < 0 || !header) throw new HelmInputError("unsafeInput", side);
    const path = row.slice(separator + 1);
    validatePath(path);
    const [, mode, type, hash, sizeText] = header;
    return {
      path,
      hash,
      size: Number(sizeText),
      regular: type === "blob" && (mode === "100644" || mode === "100755"),
    };
  });

  async function readEntry(entry: (typeof entries)[number]) {
    if (!entry.regular) throw new HelmInputError("unsafeInput", side);
    if (entry.size > MAX_SNAPSHOT_BYTES)
      throw new HelmInputError("limited", side);
    const { stdout: bytes, truncated } = await gitReadLocalPreview(
      cwd,
      ["cat-file", "blob", entry.hash],
      entry.size,
      signal,
    );
    if (truncated || bytes.length !== entry.size)
      throw new HelmInputError("inputsChanged", side);
    return bytes;
  }

  const ignorePath = posix.join(chart, ".helmignore");
  const ignoreFile = entries.find(({ path }) => path === ignorePath);
  const ignoreContents = ignoreFile ? await readEntry(ignoreFile) : undefined;
  const ignoredDirectory = ignoredHelmDirectories(ignoreContents);

  function inIgnoredDirectory(path: string) {
    for (
      let parent = posix.dirname(path);
      parent !== ".";
      parent = posix.dirname(parent)
    )
      if (ignoredDirectory(parent)) return true;
    return false;
  }

  for (const entry of entries) {
    const { path, size } = entry;
    const relative = posix.relative(chart, path);
    const inChart =
      !!relative &&
      !relative.startsWith("../") &&
      relative !== ".." &&
      !inIgnoredDirectory(relative);
    const values = request.values.flatMap((value, index) =>
      value === path ? [index] : [],
    );
    const copies = Number(inChart) + values.length;
    if (!copies) continue;
    if (!entry.regular) throw new HelmInputError("unsafeInput", side);
    snapshot.reserve(size, copies);
    const bytes =
      path === ignorePath && ignoreContents
        ? ignoreContents
        : await readEntry(entry);
    if (inChart) snapshot.addChart(relative, bytes);
    for (const index of values) snapshot.addValue(index, bytes);
  }

  return snapshot.finish();
}

type Observation = { path: string; stat: Stats };

export async function helmWorktreeInputs(
  cwd: string,
  request: HelmReviewRequest,
  signal: AbortSignal,
) {
  const side = "workspace";
  const chart = posix.dirname(request.chart);
  const snapshot = bundle(side, request);
  const observations: Observation[] = [];
  let entriesRead = 0;
  let ignoredDirectory = ignoredHelmDirectories(undefined);

  const unsafe = () => new HelmInputError("unsafeInput", side);
  const changed = () => new HelmInputError("inputsChanged", side);

  async function readFile(directory: string, entry: string, stat: Stats) {
    signal.throwIfAborted();
    if (!stat.isFile() || stat.nlink !== 1) throw unsafe();
    snapshot.reserve(stat.size);
    const file = join(directory, entry);
    try {
      return await readCheckedBytes({ file, stat });
    } catch (error) {
      const after = await lstat(file).catch((statError: unknown) => {
        if (isMissing(statError)) throw changed();
        throw statError;
      });
      if (!sameVersion(after, stat)) throw changed();
      throw error;
    }
  }

  async function readChart(folder: string) {
    await withWorktreeDirectory(cwd, folder, async ({ path }) => {
      const directory = await stat(path);
      observations.push({ path: folder, stat: directory });
      const stream = await opendir(path, {
        // Node 24 returns raw name bytes for "buffer", which OpenDirOptions omits.
        encoding: "buffer" as BufferEncoding,
      });
      const names: Buffer[] = [];
      for await (const entry of stream) {
        signal.throwIfAborted();
        if (++entriesRead > MAX_ENTRIES)
          throw new HelmInputError("limited", side);
        const rawName: unknown = entry.name;
        if (!Buffer.isBuffer(rawName)) throw unsafe();
        names.push(rawName);
      }
      if (
        folder === chart &&
        names.some((name) => name.toString() === ".helmignore")
      ) {
        const stat = await lstat(join(path, ".helmignore"));
        const bytes = await readFile(path, ".helmignore", stat);
        observations.push({ path: posix.join(chart, ".helmignore"), stat });
        snapshot.addChart(".helmignore", bytes);
        ignoredDirectory = ignoredHelmDirectories(bytes);
      }

      for (const nameBytes of names) {
        signal.throwIfAborted();
        const name = utf8(nameBytes);
        if (folder === "." && name === ".git") continue;
        if (folder === chart && name === ".helmignore") continue;
        const worktreePath = posix.join(folder, name);
        validatePath(worktreePath);
        const entry = join(path, name);
        const stat = await lstat(entry);
        if (stat.isDirectory()) {
          if (!ignoredDirectory(posix.relative(chart, worktreePath)))
            await readChart(worktreePath);
        } else {
          const bytes = await readFile(path, name, stat);
          observations.push({ path: worktreePath, stat });
          snapshot.addChart(posix.relative(chart, worktreePath), bytes);
        }
      }
    });
  }

  try {
    await lstat(join(cwd, chart)).catch((error: unknown) => {
      if (isMissing(error)) throw new HelmInputError("chartMissing", side);
      throw error;
    });
    await readChart(chart);
    for (const [index, value] of request.values.entries()) {
      try {
        await withWorktreeDirectory(cwd, dirname(value), async ({ path }) => {
          const name = posix.basename(value);
          const stat = await lstat(join(path, name));
          if (stat.isDirectory())
            throw new HelmInputError("valuesMissing", side);
          const bytes = await readFile(path, name, stat);
          observations.push({ path: value, stat });
          snapshot.addValue(index, bytes);
        });
      } catch (error) {
        if (isMissing(error)) throw new HelmInputError("valuesMissing", side);
        throw error;
      }
    }
    for (const { path, stat } of observations) {
      signal.throwIfAborted();
      const expected = join(cwd, path);
      if ((await realpath(expected)) !== expected) throw changed();
      const current = await lstat(expected);
      if (
        stat.isDirectory()
          ? !current.isDirectory() ||
            current.dev !== stat.dev ||
            current.ino !== stat.ino ||
            current.mtimeMs !== stat.mtimeMs ||
            current.ctimeMs !== stat.ctimeMs
          : !sameVersion(current, stat)
      )
        throw changed();
    }
    return snapshot.finish();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof HelmInputError) throw error;
    if (isMissing(error)) throw changed();
    throw unsafe();
  }
}

function isMissing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
