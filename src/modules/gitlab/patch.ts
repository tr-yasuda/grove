import { z } from "zod";

const lineNumber = z.int().positive().nullish();
const revision = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const diffVersion = z.object({
  base: revision,
  start: revision,
  head: revision,
});
export type DiffVersion = z.infer<typeof diffVersion>;

export function sameVersion(left: DiffVersion, right: DiffVersion) {
  return (
    left.base === right.base &&
    left.start === right.start &&
    left.head === right.head
  );
}

export function pathLabel(path: string, quote = false) {
  if (!quote && !/["\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) return path;
  return JSON.stringify(path).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) =>
      character
        .split("")
        .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
        .join(""),
  );
}

export const positionSchema = z.object({
  diffRefs: z.object({
    baseSha: revision,
    startSha: revision,
    headSha: revision,
  }),
  oldPath: z.string().min(1),
  newPath: z.string().min(1),
  positionType: z.literal("text"),
  oldLine: lineNumber,
  newLine: lineNumber,
});

export type DiffLine = {
  marker: " " | "+" | "-";
  oldLine?: number;
  newLine?: number;
  text: string;
};

export function parsePatch(patch: string): DiffLine[][] | undefined {
  const rows = patch.split("\n");
  if (rows.at(-1) === "") rows.pop();
  const hunks: DiffLine[][] = [];
  let previousOld = 0;
  let previousNew = 0;
  for (let index = 0; index < rows.length;) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(
      rows[index++],
    );
    if (!header) return;
    let oldLine = Number(header[1]);
    let newLine = Number(header[3]);
    let oldRemaining = Number(header[2] ?? 1);
    let newRemaining = Number(header[4] ?? 1);
    if (
      ![oldLine + oldRemaining, newLine + newRemaining].every(
        Number.isSafeInteger,
      ) ||
      (oldRemaining > 0 && oldLine <= previousOld) ||
      (newRemaining > 0 && newLine <= previousNew) ||
      (!oldRemaining && !newRemaining)
    )
      return;
    const lines: DiffLine[] = [];
    while (oldRemaining || newRemaining) {
      const row = rows[index++];
      const marker = row?.[0];
      if (marker !== "+" && marker !== "-" && marker !== " ") return;
      const line: DiffLine = { marker, text: row.slice(1) };
      if (marker !== "+") {
        if (!oldRemaining) return;
        line.oldLine = oldLine++;
        previousOld = line.oldLine;
        oldRemaining--;
      }
      if (marker !== "-") {
        if (!newRemaining) return;
        line.newLine = newLine++;
        previousNew = line.newLine;
        newRemaining--;
      }
      lines.push(line);
      if (rows[index] === "\\ No newline at end of file") index++;
    }
    hunks.push(lines);
  }
  return hunks.length > 0 ? hunks : undefined;
}

export function matchingLine(
  hunks: DiffLine[][],
  position: z.infer<typeof positionSchema>,
) {
  for (const lines of hunks) {
    const match = lines.find(
      (line) =>
        line.oldLine === (position.oldLine ?? undefined) &&
        line.newLine === (position.newLine ?? undefined),
    );
    if (match) return match;
  }
}
