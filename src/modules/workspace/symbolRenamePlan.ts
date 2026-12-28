import { z } from "zod";
import { nulFields } from "../git/cli.ts";
import { fileTextVersion } from "../editor/location.ts";
import { fileIdentity } from "../git/files.ts";
import { assertEditorSize, validatePath } from "../git/validation.ts";
import {
  matchSymbolConfigVersions,
  SYMBOL_CONFIG_PROBE_LIMIT,
} from "../editor/symbolConfigFiles.ts";
import {
  SYMBOL_SOURCE_LIMIT,
  verifySymbolSourceVersions,
} from "../editor/symbolSourceFiles.ts";
import {
  fileFingerprint,
  MAX_PLAN_BYTES,
  MAX_PREVIEW_LINE_UNITS,
  MAX_REPLACEMENT_LINES,
  readReplacementFile,
  staleReplacement,
  type LineReplacement,
  type PlannedReplacement,
} from "./replacementPlan.ts";
import { listSearchPaths } from "./searchText.ts";

const MAX_RENAME_EDITS = 4096;
const MAX_RENAME_CANDIDATE_FILES = 4096;
const MAX_RENAME_EDIT_UNITS = 512;
const EXCERPT_CONTEXT_UNITS = 72;
const withinLine = z
  .string()
  .min(1)
  .max(MAX_RENAME_EDIT_UNITS)
  .refine((value) => !/[\r\n\0\p{Surrogate}]/u.test(value));
const worktreePath = z.string().transform((path) => {
  validatePath(path);
  return path;
});
const sourceVersion = z
  .object({
    path: worktreePath,
    version: fileFingerprint,
  })
  .strict();
const edit = z
  .object({
    start: z.int().nonnegative(),
    before: withinLine,
    after: withinLine,
  })
  .strict()
  .refine(({ before, after }) => before !== after);

export const symbolRenameRequest = z
  .object({
    inventory: fileFingerprint,
    configs: z
      .array(sourceVersion.extend({ version: fileFingerprint.nullable() }))
      .min(1)
      .max(SYMBOL_CONFIG_PROBE_LIMIT),
    sources: z.array(sourceVersion).min(1).max(SYMBOL_SOURCE_LIMIT),
    files: z
      .array(
        z
          .object({
            path: worktreePath,
            edits: z.array(edit).min(1).max(MAX_RENAME_EDITS),
          })
          .strict(),
      )
      .min(1)
      .max(SYMBOL_SOURCE_LIMIT),
  })
  .strict()
  .refine(
    ({ files }) =>
      files.reduce((sum, file) => sum + file.edits.length, 0) <=
      MAX_RENAME_EDITS,
  );
export type SymbolRenameRequest = z.infer<typeof symbolRenameRequest>;
type RenameSnapshot = Pick<
  SymbolRenameRequest,
  "inventory" | "configs" | "sources"
>;

export async function symbolRenameInventory(cwd: string) {
  const paths = nulFields(await listSearchPaths(cwd)).filter(
    (path) => !path.split("/").includes("node_modules"),
  );
  const files = paths
    .filter((path) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path))
    .sort();
  const configPaths = paths
    .filter((path) => /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/.test(path))
    .sort();
  if (
    files.length > MAX_RENAME_CANDIDATE_FILES ||
    configPaths.length > SYMBOL_CONFIG_PROBE_LIMIT
  )
    throw Error("名前の変更で調べられるファイル数を超えました。");
  return {
    files,
    configPaths,
    version: fileTextVersion(JSON.stringify([files, configPaths])),
  };
}

export async function assertRenameSnapshot(
  cwd: string,
  snapshot: RenameSnapshot,
) {
  const inventory = await symbolRenameInventory(cwd);
  if (
    inventory.version !== snapshot.inventory ||
    !(await matchSymbolConfigVersions(cwd, snapshot.configs)) ||
    !(await verifySymbolSourceVersions(cwd, snapshot.sources)).current
  )
    throw staleReplacement();
  return new Set(inventory.files);
}

export async function prepareSymbolRename(
  cwd: string,
  input: SymbolRenameRequest,
) {
  const request = symbolRenameRequest.parse(input);
  const listed = await assertRenameSnapshot(cwd, request);
  const sourcePaths = new Set(request.sources.map(({ path }) => path));
  const changedPaths = new Set<string>();
  const plans: PlannedReplacement[] = [];
  let totalLines = 0;
  let totalBytes = 0;
  for (const { path, edits } of request.files) {
    if (!listed.has(path) || !sourcePaths.has(path) || changedPaths.has(path))
      throw staleReplacement(path);
    changedPaths.add(path);
    const { content: before, stat } = await readReplacementFile(cwd, path);
    const lines = before.split(/(\r\n|\r|\n)/);
    const changes: LineReplacement[] = [];
    const sorted = edits.toSorted((left, right) => left.start - right.start);
    let offset = 0;
    let editIndex = 0;
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 2) {
      const original = lines[lineIndex];
      const end = offset + original.length;
      const nextOffset = end + (lines[lineIndex + 1]?.length ?? 0);
      const first = sorted[editIndex];
      if (first && first.start < end) {
        const parts: string[] = [];
        let last = 0;
        const countBefore = editIndex;
        while (editIndex < sorted.length && sorted[editIndex].start < end) {
          const edit = sorted[editIndex++];
          const start = edit.start - offset;
          if (
            start < last ||
            original.slice(start, start + edit.before.length) !== edit.before
          )
            throw staleReplacement(path);
          parts.push(original.slice(last, start), edit.after);
          last = start + edit.before.length;
        }
        parts.push(original.slice(last));
        const updated = parts.join("");
        const line = lineIndex / 2 + 1;
        const lineEdits = sorted.slice(countBefore, editIndex);
        if (
          Math.max(original.length, updated.length) <= MAX_PREVIEW_LINE_UNITS
        ) {
          changes.push({
            line,
            before: original,
            after: updated,
            count: lineEdits.length,
          });
        } else {
          changes.push(
            ...lineEdits.map((edit, index) => {
              const start = edit.start - offset;
              const end = start + edit.before.length;
              const previous = lineEdits[index - 1];
              const next = lineEdits[index + 1];
              const previousEnd = previous
                ? previous.start - offset + previous.before.length
                : 0;
              const nextStart = next ? next.start - offset : original.length;
              let from = Math.max(previousEnd, start - EXCERPT_CONTEXT_UNITS);
              let to = Math.min(nextStart, end + EXCERPT_CONTEXT_UNITS);
              if (from > 0 && (original.codePointAt(from - 1) ?? 0) > 0xffff)
                from--;
              if (
                to < original.length &&
                (original.codePointAt(to - 1) ?? 0) > 0xffff
              )
                to++;
              const left = (from > 0 ? "…" : "") + original.slice(from, start);
              const right =
                original.slice(end, to) + (to < original.length ? "…" : "");
              return {
                line,
                column: start + 1,
                before: left + edit.before + right,
                after: left + edit.after + right,
                count: 1,
                excerpt: true as const,
              };
            }),
          );
        }
        lines[lineIndex] = updated;
        if (++totalLines > MAX_REPLACEMENT_LINES)
          throw Error("名前を変更する行数が100行を超えました。");
      }
      offset = nextOffset;
    }
    if (editIndex !== sorted.length) throw staleReplacement(path);
    const after = lines.join("");
    const afterBytes = Buffer.byteLength(after);
    assertEditorSize(afterBytes);
    totalBytes += stat.size + afterBytes;
    if (totalBytes > MAX_PLAN_BYTES)
      throw Error("名前の変更前後のファイルが合計 32 MiB を超えます。");
    plans.push({ path, before, after, original: fileIdentity(stat), changes });
  }
  await assertRenameSnapshot(cwd, request);
  return plans;
}
