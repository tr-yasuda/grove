import { gitReadLocal, gitReadLocalPreview, nulFields } from "../git/cli.ts";
import { revision, validatePath } from "../git/validation.ts";
import type { FlywaySource } from "./reviewContract.ts";
import {
  addFlywaySource,
  captureBudget,
  FlywayReviewInputError,
  isFlywaySource,
  MAX_REVIEW_ENTRIES,
  pathInSqlRoot,
} from "./reviewInput.ts";

// A tree can contain arbitrarily long nested paths even when no SQL matches.
const MAX_TREE_LISTING_BYTES = 4 * 1024 * 1024;

export async function captureFlywayBase(
  cwd: string,
  base: string,
  roots: string[],
  signal: AbortSignal,
) {
  const listing = await gitReadLocalPreview(
    cwd,
    [
      "ls-tree",
      "-rtlz",
      revision(base),
      "--",
      ...(roots.includes(".") ? [] : roots),
    ],
    MAX_TREE_LISTING_BYTES,
    signal,
  );
  if (listing.truncated) throw new FlywayReviewInputError("limited");
  const fields = nulFields(listing.stdout);
  const directories = new Set(["."]);
  const files = [];
  const addToBudget = captureBudget();
  if (fields.length > MAX_REVIEW_ENTRIES)
    throw new FlywayReviewInputError("limited");
  for (const field of fields) {
    signal.throwIfAborted();
    const header =
      /^(?<mode>\d{6}) (?:blob|commit|tree) (?<oid>[a-f0-9]+) +(?<size>\d+|-)\t/.exec(
        field,
      );
    if (!header?.groups) throw new FlywayReviewInputError("input");
    const { mode, oid, size } = header.groups;
    const path = field.slice(header[0].length);
    validatePath(path);
    const root = roots.find((root) => pathInSqlRoot(path, root));
    if (!root) continue;
    const withinRoot = root === "." ? path : path.slice(root.length + 1);
    if (withinRoot.split("/").some((part) => part.startsWith("."))) continue;
    if (mode === "040000") {
      directories.add(path);
    } else {
      if (mode !== "100644" && mode !== "100755")
        throw new FlywayReviewInputError("input", path);
      if (!roots.includes(path) && isFlywaySource(path)) {
        addToBudget(Number(size), path);
        files.push({ path, oid: revision(oid), size: Number(size) });
      }
    }
  }
  for (const root of roots) {
    if (!directories.has(root))
      throw new FlywayReviewInputError("missing", root);
  }
  const sources = new Map<string, FlywaySource>();
  if (!files.length) return sources;
  const blobs = await gitReadLocal(cwd, ["cat-file", "--batch"], {
    input: files.map(({ oid }) => `${oid}\n`).join(""),
    signal,
  });
  let offset = 0;
  for (const { path, oid, size } of files) {
    const header = `${oid} blob ${size}\n`;
    const start = offset + header.length;
    const end = start + size;
    if (blobs.toString("ascii", offset, start) !== header || blobs[end] !== 10)
      throw new FlywayReviewInputError("input", path);
    addFlywaySource(sources, path, blobs.subarray(start, end));
    offset = end + 1;
  }
  if (offset !== blobs.length) throw new FlywayReviewInputError("input");
  return sources;
}
