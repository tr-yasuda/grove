export type DiffSide = "LEFT" | "RIGHT";
export type GitHubDiffSelection = {
  path: string;
  line: number;
  side: DiffSide;
  startLine?: number;
  startSide?: DiffSide;
  excerpt: string;
};

type DiffLine = {
  marker: " " | "+" | "-";
  text: string;
  LEFT?: number;
  RIGHT?: number;
};

export type DiffHunk = {
  header: string;
  lines: DiffLine[];
};

export type DiffFile = {
  path: string;
  hunks: DiffHunk[];
};

const pathEscapes = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["a", "\x07"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["v", "\x0b"],
]);

function diffPath(header: string, prefix: string) {
  const value = header.endsWith("\t") ? header.slice(0, -1) : header;
  if (value.startsWith(prefix)) return value.slice(prefix.length);
  if (!value.startsWith(`"${prefix}`) || !value.endsWith('"')) return;
  const path = value.slice(prefix.length + 1, -1);
  try {
    return path.replace(
      /(?:\\[0-7]{3})+|\\(.)/g,
      (token, single: string | undefined) => {
        if (single !== undefined) {
          const replacement = pathEscapes.get(single);
          if (replacement === undefined) throw new Error("Invalid quoted path");
          return replacement;
        }
        const bytes = token
          .slice(1)
          .split("\\")
          .map((octal) => Number.parseInt(octal, 8));
        if (bytes.some((byte) => byte > 255))
          throw new Error("Invalid quoted path byte");
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(Uint8Array.from(bytes));
      },
    );
  } catch {
    return;
  }
}

export function parseGitHubDiff(diff: string): DiffFile[] {
  const rows = diff.split("\n");
  const files: DiffFile[] = [];
  let current: DiffFile | undefined;
  let oldPathHeader: string | undefined;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    if (row.startsWith("diff --git ")) {
      current = undefined;
      oldPathHeader = undefined;
    } else if (row.startsWith("--- ")) {
      oldPathHeader = row.slice(4);
    } else if (row.startsWith("+++ ") && oldPathHeader !== undefined) {
      const newPathHeader = row.slice(4);
      const path =
        newPathHeader === "/dev/null"
          ? diffPath(oldPathHeader, "a/")
          : diffPath(newPathHeader, "b/");
      oldPathHeader = undefined;
      if (path) {
        current = { path, hunks: [] };
        files.push(current);
      }
    } else if (current && row.startsWith("@@ ")) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
      if (!header) continue;
      let left = Number(header[1]);
      let right = Number(header[3]);
      let leftCount = Number(header[2] ?? 1);
      let rightCount = Number(header[4] ?? 1);
      if (![left, right, leftCount, rightCount].every(Number.isSafeInteger))
        continue;
      const lines: DiffLine[] = [];
      while (leftCount > 0 || rightCount > 0) {
        const content = rows[index + 1];
        if (content === "\\ No newline at end of file") {
          index++;
          continue;
        }
        const marker = content?.[0];
        if (marker !== " " && marker !== "+" && marker !== "-") break;
        if (
          (marker !== "+" && leftCount <= 0) ||
          (marker !== "-" && rightCount <= 0)
        )
          break;
        const line: DiffLine = { marker, text: content!.slice(1) };
        if (marker !== "+") {
          line.LEFT = left++;
          leftCount--;
        }
        if (marker !== "-") {
          line.RIGHT = right++;
          rightCount--;
        }
        lines.push(line);
        index++;
      }
      if (!leftCount && !rightCount) current.hunks.push({ header: row, lines });
    }
  }
  return files;
}

export function selectGitHubLines(
  file: DiffFile,
  side: DiffSide,
  start: number,
  end: number,
): GitHubDiffSelection | undefined {
  const first = Math.min(start, end);
  const last = Math.max(start, end);
  for (const { lines } of file.hunks) {
    const range = lines.filter((line) => {
      const number = line[side];
      return number !== undefined && number >= first && number <= last;
    });
    if (range.length !== last - first + 1) continue;
    return {
      path: file.path,
      line: last,
      side,
      ...(first < last ? { startLine: first, startSide: side } : {}),
      excerpt: range.map((line) => line.text).join("\n"),
    };
  }
}
