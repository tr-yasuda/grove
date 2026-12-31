import { gitReadLocalPreview, gitReadLocalText } from "./cli.ts";
import { settleTogether } from "./settle.ts";
import { revision, text } from "./validation.ts";

// Git prefixes every patch content line, so a NUL at the start of a
// line marks metadata even when a historical blob contains NUL bytes.
const COMMIT_DELIMITER = "\n\0";
const METADATA_FIELD_COUNT = 5;
const LINE_FEED = 10;
const INVALID_HISTORY = "選択範囲の Git 履歴を読み取れません。";
const MAX_SELECTION_HISTORY_COMMITS = 150;
const MAX_SELECTION_HISTORY_BYTES = 2 * 1024 * 1024;
const SELECTION_HISTORY_TIMEOUT_MS = 15_000;

function parseHistory(output: Buffer, truncated: boolean) {
  const commits = [];
  let recordStart = 0;
  while (
    recordStart < output.length &&
    commits.length < MAX_SELECTION_HISTORY_COMMITS
  ) {
    const nextRecord = output.indexOf(COMMIT_DELIMITER, recordStart + 1);
    if (nextRecord < 0 && truncated) break;
    const recordEnd = nextRecord < 0 ? output.length : nextRecord + 1;
    if (output[recordStart] !== 0) throw Error(INVALID_HISTORY);
    const record = output.subarray(recordStart + 1, recordEnd);

    const fields = [];
    let offset = 0;
    for (let index = 0; index < METADATA_FIELD_COUNT; index++) {
      const delimiter = record.indexOf(0, offset);
      if (delimiter < 0) throw Error(INVALID_HISTORY);
      fields.push(record.toString("utf8", offset, delimiter));
      offset = delimiter + 1;
    }
    // tformat terminates the commit with a line feed. Git adds a blank line
    // before a patch, while merge records can end immediately after metadata.
    if (
      record[offset] !== LINE_FEED ||
      record.at(-1) !== LINE_FEED ||
      (offset + 1 < record.length && record[offset + 1] !== LINE_FEED)
    )
      throw Error(INVALID_HISTORY);

    const [id, date, author, authorEmail, subject] = fields;
    let patch: string | null;
    try {
      patch = text(record.subarray(offset + 2));
    } catch {
      patch = null;
    }
    commits.push({
      id: revision(id),
      date,
      author,
      authorEmail,
      subject,
      patch,
    });
    recordStart = recordEnd;
  }
  return { commits, limited: truncated || recordStart < output.length };
}

export async function selectionHistory(
  cwd: string,
  tip: string,
  path: string,
  start: number,
  end: number,
  signal: AbortSignal,
) {
  const deadline = AbortSignal.timeout(SELECTION_HISTORY_TIMEOUT_MS);
  const readSignal = AbortSignal.any([signal, deadline]);
  try {
    const [{ stdout, truncated }, shallow] = await settleTogether([
      gitReadLocalPreview(
        cwd,
        [
          // Line history can read diff.orderFile even with a command-line -O.
          "-c",
          "diff.orderFile=/dev/null",
          "log",
          "--root",
          "--no-follow",
          "--find-renames",
          "--no-use-mailmap",
          "--no-notes",
          "--no-show-signature",
          "--no-decorate",
          "--no-color",
          "--diff-merges=off",
          "--no-ext-diff",
          "--no-textconv",
          "--text",
          "--encoding=UTF-8",
          `--max-count=${MAX_SELECTION_HISTORY_COMMITS + 1}`,
          "--format=tformat:%x00%H%x00%aI%x00%an%x00%ae%x00%s%x00",
          `-L${start},${end}:${path}`,
          tip,
          "--",
        ],
        MAX_SELECTION_HISTORY_BYTES,
        readSignal,
      ),
      gitReadLocalText(cwd, ["rev-parse", "--is-shallow-repository"], {
        signal: readSignal,
      }),
    ]);
    return {
      tip,
      shallow: shallow === "true",
      ...parseHistory(stdout, truncated),
    };
  } catch {
    signal.throwIfAborted();
    if (deadline.aborted)
      throw new DOMException(
        "選択範囲の Git 履歴の読み込みが制限時間に達しました。",
        "TimeoutError",
      );
    throw Error("選択範囲の Git 履歴を読み込めません。");
  }
}
