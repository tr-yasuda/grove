const MAX_LCOV_RECORDS = 250_000;
const INVALID_REPORT = { error: "invalid" } as const;

type Line = { covered: boolean; checksum?: string };
type FileCoverage = { lines: Map<number, Line>; version?: string };
type RecordCoverage = {
  file: FileCoverage;
  lines: Set<number>;
  covered: number;
  LF?: number;
  LH?: number;
};

function summarizeFile(path: string, { lines }: FileCoverage) {
  const missed = Array.from(lines)
    .filter(([, line]) => !line.covered)
    .map(([number]) => number)
    .sort((left, right) => left - right);
  const missedRanges: string[] = [];
  for (let index = 0; index < missed.length; index++) {
    const first = missed[index]!;
    let last = first;
    while (index + 1 < missed.length && missed[index + 1] === last + 1) {
      last++;
      index++;
    }
    missedRanges.push(first === last ? String(first) : `${first}–${last}`);
  }
  return {
    path,
    lineCount: lines.size,
    missedCount: missed.length,
    missedRanges,
  };
}

export type LcovFile = ReturnType<typeof summarizeFile>;

type LcovResult = { files: LcovFile[] } | { error: "invalid" | "tooLarge" };

export function parseLcov(text: string): LcovResult {
  const files = new Map<string, FileCoverage>();
  let current: RecordCoverage | undefined;
  let recordCount = 0;
  let pendingTestName = false;
  // Bound the map and sort work independently of the IPC file size limit.
  // Skip blank lines before allocating a match for each record.
  const records = text
    .replace(/^\uFEFF/, "")
    .matchAll(/(?:^|\n)([^\S\n]*\S[^\n]*)/g);
  for (const [, record] of records) {
    const line = record!.replace(/\r$/, "");
    if (++recordCount > MAX_LCOV_RECORDS) return { error: "tooLarge" };
    if (line.startsWith("#")) continue;

    if (line.startsWith("TN:")) {
      if (current || pendingTestName) return INVALID_REPORT;
      pendingTestName = true;
    } else if (/^(SF|KF):/.test(line)) {
      const path = line.slice(3);
      if (current || !path.trim() || /\p{Cc}/u.test(path))
        return INVALID_REPORT;
      const file = files.get(path) ?? { lines: new Map() };
      files.set(path, file);
      current = { file, lines: new Set(), covered: 0 };
      pendingTestName = false;
    } else if (!current) {
      return INVALID_REPORT;
    } else if (line === "end_of_record") {
      if (
        (current.LF !== undefined && current.LF !== current.lines.size) ||
        (current.LH !== undefined && current.LH !== current.covered)
      )
        return INVALID_REPORT;
      current = undefined;
    } else if (line.startsWith("VER:")) {
      const version = line.slice(4);
      if (
        !version ||
        (current.file.version && current.file.version !== version)
      )
        return INVALID_REPORT;
      current.file.version = version;
    } else if (line.startsWith("DA:")) {
      const fields = /^DA:(\d+),(\d+)(?:,([^,]+))?$/.exec(line);
      if (!fields) return INVALID_REPORT;
      const number = Number(fields[1]);
      if (number < 1 || !Number.isSafeInteger(number)) return INVALID_REPORT;
      if (current.lines.has(number)) return INVALID_REPORT;
      const covered = /[1-9]/.test(fields[2]!);
      current.lines.add(number);
      if (covered) current.covered++;
      const prior = current.file.lines.get(number);
      const checksum = fields[3];
      if (prior?.checksum && checksum && prior.checksum !== checksum)
        return INVALID_REPORT;
      current.file.lines.set(number, {
        covered: !!prior?.covered || covered,
        checksum: prior?.checksum ?? checksum,
      });
    } else if (line.startsWith("LF:") || line.startsWith("LH:")) {
      const summary = line.startsWith("LF:") ? "LF" : "LH";
      if (current[summary] !== undefined || !/^[0-9]+$/.test(line.slice(3)))
        return INVALID_REPORT;
      current[summary] = Number(line.slice(3));
    } else if (!/^[A-Z]+:/.test(line)) {
      return INVALID_REPORT;
    }
  }
  if (current || pendingTestName || files.size === 0) return INVALID_REPORT;
  return {
    files: Array.from(files, ([path, file]) => summarizeFile(path, file)),
  };
}
