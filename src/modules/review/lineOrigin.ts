import {
  gitReadLocal,
  gitReadLocalPreview,
  gitReadLocalText,
} from "../git/cli.ts";
import { changes, historyFile } from "../git/diff.ts";
import { revision, utf8, validatePath } from "../git/validation.ts";

export type LineOriginSelection = {
  base: string;
  target: string;
  head?: string;
  path: string;
  oldPath: string;
  side: "old" | "new";
  line: number;
  code: string;
};

export type LineOrigin =
  | {
      kind: "commit";
      commit: string;
      subject: string;
      author: string;
      authoredAt: number | undefined;
      path: string;
      line: number;
    }
  | {
      kind:
        | "snapshot"
        | "unavailable"
        | "uncommitted"
        | "shallow"
        | "replacements";
    };

const MAX_PATCH_PREVIEW_BYTES = 128 * 1024;

export async function lineOrigin(
  cwd: string,
  selection: LineOriginSelection,
): Promise<LineOrigin> {
  const { path, oldPath, base, target, side, line, code } = selection;
  validatePath(path);
  validatePath(oldPath);
  const [baseObject, targetObject, replacements] = await Promise.all([
    resolveObject(cwd, base),
    resolveObject(cwd, target),
    gitReadLocalText(cwd, [
      "for-each-ref",
      "--count=1",
      "--format=%(refname)",
      "refs/replace/",
    ]),
  ]);
  if (replacements) return { kind: "replacements" };
  if (baseObject !== base || targetObject !== target)
    return { kind: "unavailable" };
  const original = side === "old";
  const object = original ? base : target;
  const selectedPath = original ? oldPath : path;
  const change = (
    await changes(cwd, base, target, false, "local-history")
  ).find((entry) => entry.path === path && entry.oldPath === oldPath);
  if (!change || (original ? change.status === "A" : change.status === "D"))
    return { kind: "unavailable" };
  const file = await historyFile(cwd, object, selectedPath);
  if (!file.blob || gitFileLine(file.text, line) !== code)
    return { kind: "unavailable" };
  const type = await gitReadLocalText(cwd, ["cat-file", "-t", object]);
  if (type === "commit") return blamedLine(cwd, object, selectedPath, line);
  if (type !== "tree" || original || !selection.head)
    return { kind: "snapshot" };

  const head = revision(selection.head);
  if ((await gitReadLocalText(cwd, ["rev-parse", "--verify", "HEAD"])) !== head)
    return { kind: "unavailable" };
  const checkoutChange = (
    await changes(cwd, head, object, false, "local-history")
  ).find((entry) => entry.path === selectedPath);
  if (checkoutChange?.status === "A") return { kind: "uncommitted" };
  const committedPath = checkoutChange?.oldPath ?? selectedPath;
  const committed = await historyFile(cwd, head, committedPath);
  if (!committed.blob) return { kind: "uncommitted" };
  const committedLine =
    committed.blob === file.blob
      ? line
      : await lineInCommittedBlob(cwd, committed.blob, file.blob, line);
  if (committedLine === undefined) return { kind: "uncommitted" };
  if (gitFileLine(committed.text, committedLine) !== code)
    return { kind: "unavailable" };
  return blamedLine(cwd, head, committedPath, committedLine);
}

function resolveObject(cwd: string, id: string) {
  return gitReadLocalText(cwd, [
    "rev-parse",
    "--verify",
    `${revision(id)}^{object}`,
  ]).catch(() => undefined);
}

function gitFileLine(text: string, line: number) {
  // Monaco treats bare CR as a line break, but Git only counts LF.
  if (!Number.isSafeInteger(line) || line < 1 || /\r(?!\n)/.test(text)) return;
  let start = text.startsWith("\uFEFF") ? 1 : 0;
  for (let current = 1; current < line; current++) {
    const delimiter = text.indexOf("\n", start);
    if (delimiter < 0) return;
    start = delimiter + 1;
  }
  if (start >= text.length) return;
  const delimiter = text.indexOf("\n", start);
  return text
    .slice(start, delimiter === -1 ? undefined : delimiter)
    .replace(/\r$/, "");
}

async function lineInCommittedBlob(
  cwd: string,
  oldBlob: string,
  newBlob: string,
  line: number,
) {
  const patch = await gitReadLocalText(cwd, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--unified=0",
    "--inter-hunk-context=0",
    "--no-indent-heuristic",
    "--diff-algorithm=myers",
    "--output-indicator-new=+",
    "--output-indicator-old=-",
    "--output-indicator-context= ",
    "--text",
    oldBlob,
    newBlob,
    "--",
  ]);
  let offset = 0;
  for (const patchLine of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(patchLine);
    if (!hunk) continue;
    const [, oldCount, newStart, newCount] = hunk;
    const inserted = Number(newCount ?? 1);
    // Git gives an empty hunk the number of the line before that hunk.
    const start = Number(newStart) + (inserted === 0 ? 1 : 0);
    if (line < start) break;
    if (line < start + inserted) return undefined;
    offset += Number(oldCount ?? 1) - inserted;
  }
  return line + offset;
}

async function blamedLine(
  cwd: string,
  commit: string,
  path: string,
  line: number,
): Promise<LineOrigin> {
  const result = await gitReadLocalText(cwd, [
    "-c",
    "core.quotePath=true",
    "-c",
    "blame.showRoot=false",
    "blame",
    "--encoding=UTF-8",
    "--no-textconv",
    "--line-porcelain",
    "--ignore-revs-file",
    "",
    `-L${line},${line}`,
    commit,
    "--",
    path,
  ]);
  const fields = result.split("\n");
  const header = /^([0-9a-f]+) (\d+) (\d+) 1$/.exec(fields[0]);
  const filename = porcelainValue(fields, "filename");
  const subject = porcelainValue(fields, "summary");
  const author = porcelainValue(fields, "author");
  const authoredAt = Number(porcelainValue(fields, "author-time")) * 1_000;
  if (!header || Number(header[3]) !== line || !filename)
    return { kind: "unavailable" };
  const originCommit = revision(header[1]);
  if (fields.includes("boundary") && (await firstParent(cwd, originCommit)))
    return { kind: "shallow" };
  return {
    kind: "commit",
    commit: originCommit,
    line: Number(header[2]),
    path: blamePath(filename),
    subject: subject ?? "",
    author: author ?? "",
    authoredAt: Number.isNaN(new Date(authoredAt).valueOf())
      ? undefined
      : authoredAt,
  };
}

function porcelainValue(fields: string[], key: string) {
  const prefix = `${key} `;
  return fields.find((field) => field.startsWith(prefix))?.slice(prefix.length);
}

const pathEscapes: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  '"': '"',
  "\\": "\\",
};

function blamePath(filename: string) {
  if (!filename.startsWith('"')) return filename;
  const escapedBytes = filename
    .slice(1, -1)
    .replace(/\\([0-7]{3}|[abtnvfr"\\])/g, (_match, escape: string) =>
      escape.length === 3
        ? String.fromCharCode(Number.parseInt(escape, 8))
        : pathEscapes[escape],
    );
  return utf8(Buffer.from(escapedBytes, "latin1"));
}

async function firstParent(cwd: string, commit: string) {
  const object = await gitReadLocal(cwd, ["cat-file", "commit", commit]);
  const endOfHeaders = object.indexOf("\n\n");
  const headers = object.toString(
    "latin1",
    0,
    endOfHeaders < 0 ? object.length : endOfHeaders,
  );
  const parent = /^parent ([0-9a-f]+)$/m.exec(headers)?.[1];
  return parent && revision(parent);
}

export async function commitOriginPatch(cwd: string, commit: string) {
  const id = revision(commit);
  if (
    (await gitReadLocalText(cwd, [
      "rev-parse",
      "--verify",
      `${id}^{commit}`,
    ])) !== id
  )
    throw Error("コミットの差分を読み込めません。");
  const parent = await firstParent(cwd, id);
  const options = [
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--find-renames",
    "--submodule=short",
  ];
  const args = parent
    ? ["diff", ...options, parent, id, "--"]
    : [
        "diff-tree",
        "--root",
        "--no-commit-id",
        "-r",
        "--patch",
        ...options,
        id,
        "--",
      ];
  const { stdout, truncated } = await gitReadLocalPreview(
    cwd,
    ["-c", "core.quotePath=false", ...args],
    MAX_PATCH_PREVIEW_BYTES,
  );
  return {
    parent,
    text: new TextDecoder().decode(stdout, { stream: truncated }),
    truncated,
  };
}
