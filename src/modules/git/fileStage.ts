import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, gitReadLocal, gitReadLocalText } from "./cli.ts";
import { checked, fileIdentity, readCheckedBytes } from "./files.ts";
import { pathFields } from "./pathFields.ts";
import { settleTogether } from "./settle.ts";
import {
  assertEditorSize,
  revision,
  text,
  utf8,
  validatePath,
} from "./validation.ts";

export type FileStageAction = "stage" | "unstage";
export type FileVersion = { mode: "100644" | "100755"; oid: string } | null;

export function fileStageHead(cwd: string) {
  return gitReadLocalText(cwd, ["rev-parse", "--verify", "HEAD"]).then(
    revision,
  );
}

export const fileStageRawDiffOptions = [
  "--raw",
  "--no-abbrev",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--ignore-submodules=dirty",
  "--ita-invisible-in-index",
  "-O/dev/null",
  "-z",
];

const noFsmonitor = ["-c", "core.fsmonitor=false"];

type FileStageErrorKind =
  | "stale"
  | "unsupported"
  | "attributes"
  | "encoding"
  | "too-large"
  | "conflict"
  | "busy"
  | "locked"
  | "unknown-outcome";

export function fileStageError(
  kind: FileStageErrorKind,
  message: string,
  cause?: unknown,
) {
  return Error(`[file-stage:${kind}] ${message}`, { cause });
}

export function changedFileStage() {
  return fileStageError(
    "stale",
    "HEAD、対象ファイル、またはステージの内容が変わりました。差分を確認し直してください。",
  );
}

function unsupportedPath() {
  return fileStageError(
    "unsupported",
    "通常の UTF-8 テキストファイルだけを操作できます。リンク、ディレクトリ、特殊なインデックス項目には Git を利用してください。",
  );
}

function version(mode: string, oid: string): NonNullable<FileVersion> {
  if (mode !== "100644" && mode !== "100755") throw unsupportedPath();
  return { mode, oid: revision(oid) };
}

export function sameFileVersion(current: FileVersion, expected: FileVersion) {
  return current?.oid === expected?.oid && current?.mode === expected?.mode;
}

function parentPaths(path: string) {
  const parts = path.split("/");
  return parts
    .slice(0, -1)
    .map((_, index) => parts.slice(0, index + 1).join("/"));
}

async function stagedVersion(
  cwd: string,
  head: string,
  path: string,
  parents: string[],
) {
  const output = await gitReadLocal(cwd, [
    ...noFsmonitor,
    "ls-files",
    "-v",
    "--stage",
    "-z",
    "--",
    path,
    ...parents,
  ]);
  const bytes = (value: string) =>
    Buffer.from(value, "utf8").toString("latin1");
  const target = bytes(path);
  const ancestors = parents.map(bytes);
  let entry: FileVersion = null;
  for (const field of output.toString("latin1").split("\0").filter(Boolean)) {
    const tab = field.indexOf("\t");
    if (tab < 0) throw unsupportedPath();
    const entryPath = field.slice(tab + 1);
    if (entryPath !== target) {
      if (entryPath.startsWith(target + "/") || ancestors.includes(entryPath))
        throw unsupportedPath();
      continue;
    }
    const [, flag, mode, oid, stage] =
      /^([A-Za-z?]) ([0-7]{6}) ([a-f0-9]+) ([0-3])$/.exec(
        field.slice(0, tab),
      ) ?? [];
    if (stage && stage !== "0")
      throw fileStageError(
        "conflict",
        "対象ファイルに Git の競合があります。競合を解決してから操作してください。",
      );
    if (entry || flag !== "H") throw unsupportedPath();
    entry = version(mode, oid);
  }
  if (entry) {
    // ls-files reports intent-to-add as an empty blob. It cannot be restored
    // from a mode and blob ID, so compare the raw staged difference both ways.
    const compare = (option: string) =>
      gitReadLocal(cwd, [
        ...noFsmonitor,
        "diff-index",
        "--cached",
        ...fileStageRawDiffOptions,
        option,
        head,
        "--",
        path,
      ]);
    const [visible, invisible] = await settleTogether([
      compare("--ita-visible-in-index"),
      compare("--ita-invisible-in-index"),
    ]);
    if (!visible.equals(invisible)) throw unsupportedPath();
  }
  return entry;
}

async function headVersion(
  cwd: string,
  head: string,
  path: string,
  parents: string[],
) {
  const entries = pathFields(
    await gitReadLocal(cwd, ["ls-tree", "-z", head, "--", ...parents, path]),
  );
  let result: FileVersion = null;
  for (const entry of entries) {
    if (typeof entry !== "string") throw unsupportedPath();
    const tab = entry.indexOf("\t");
    const entryPath = entry.slice(tab + 1);
    const [, mode, kind, oid] =
      /^(\d{6}) (blob|tree|commit) ([a-f0-9]+)$/.exec(entry.slice(0, tab)) ??
      [];
    if (entryPath === path) result = version(mode, oid);
    else if (parents.includes(entryPath) && kind !== "tree")
      throw unsupportedPath();
  }
  return result;
}

export async function fileStageAttributes(
  cwd: string,
  path: string,
  source: string[] = [],
) {
  const output = await gitReadLocal(cwd, [
    ...noFsmonitor,
    "check-attr",
    ...source,
    "-z",
    "--all",
    "--",
    path,
  ]);
  const fields = output.toString("latin1").split("\0");
  const attributes = new Map<string, string>();
  for (let index = 1; index + 1 < fields.length; index += 3)
    attributes.set(fields[index], fields[index + 1]);
  return attributes;
}

export async function readStageAutoCrlf(cwd: string) {
  const value = await gitReadLocalText(cwd, [
    "config",
    "--get",
    "--default=false",
    "core.autocrlf",
  ]);
  switch (value.toLowerCase()) {
    case "input":
    case "true":
      return true;
    case "false":
      return false;
    default:
      return (
        (await gitReadLocalText(cwd, [
          "config",
          "--get",
          "--type=bool",
          "--default=false",
          "core.autocrlf",
        ])) === "true"
      );
  }
}

export async function trackedFileCrlfMode(
  cwd: string,
  path: string,
  autoCrlf: boolean,
) {
  const [attribute, listedPath, ...other] = pathFields(
    await gitReadLocal(cwd, [
      ...noFsmonitor,
      "ls-files",
      "--format=%(eolattr)%x00%(path)",
      "-z",
      "--",
      path,
    ]),
  );
  if (listedPath !== path || other.length || typeof attribute !== "string")
    throw changedFileStage();
  if (attribute === "") return autoCrlf ? "auto" : "none";
  if (attribute === "-text") return "none";
  return attribute.startsWith("text=auto") ? "auto" : "text";
}

function untrackedFileMayConvertCrlf(
  attrs: ReadonlyMap<string, string>,
  autoCrlf: boolean,
) {
  // check-attr represents both -text and text=unset as "unset". Without an
  // index entry to query, a possible fallback to crlf, eol or config is unsafe.
  const enablesText = (name: string) =>
    ["set", "auto", "input"].includes(attrs.get(name) ?? "");
  return (
    enablesText("text") ||
    enablesText("crlf") ||
    ["lf", "crlf"].includes(attrs.get("eol") ?? "") ||
    autoCrlf
  );
}

export function hasFileStageFilter(attrs: ReadonlyMap<string, string>) {
  return ["filter", "ident", "working-tree-encoding"].some((name) =>
    attrs.has(name),
  );
}

async function headAttributes(cwd: string, head: string, path: string) {
  try {
    return await fileStageAttributes(cwd, path, ["--source=" + head]);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === 129))
      throw error;
    // Git 2.43 より前は --source を使えない。対象の属性ファイルが
    // HEAD と一致すれば、並行して取得する --cached の結果を使える。
    const changed = await gitReadLocal(cwd, [
      ...noFsmonitor,
      "diff-index",
      "--cached",
      ...fileStageRawDiffOptions,
      head,
      "--",
      ".gitattributes",
      ...parentPaths(path).map((dir) => dir + "/.gitattributes"),
    ]);
    if (changed.length)
      throw fileStageError(
        "attributes",
        "HEAD の属性の確認には Git 2.43 以降が必要です。",
      );
    return new Map<string, string>();
  }
}

async function stageConfiguration(cwd: string, head: string, path: string) {
  const config = (name: string, fallback: string) =>
    gitReadLocalText(cwd, [
      "config",
      "--get",
      "--type=bool",
      "--default=" + fallback,
      name,
    ]);
  const [attrs, fileMode, autoCrlf] = await settleTogether([
    settleTogether([
      fileStageAttributes(cwd, path),
      fileStageAttributes(cwd, path, ["--cached"]),
      headAttributes(cwd, head, path),
    ]),
    config("core.filemode", "true"),
    readStageAutoCrlf(cwd),
  ]);
  if (attrs.some(hasFileStageFilter))
    throw fileStageError(
      "unsupported",
      "Git のフィルターや文字コード変換が設定されたファイルは操作できません。",
    );
  if (attrs.some((values) => values.get("diff") === "unset"))
    throw unsupportedPath();
  return {
    fileMode: fileMode === "true",
    workingAttrs: attrs[0],
    autoCrlf,
  };
}

async function workingVersion(cwd: string, path: string, parents: string[]) {
  for (const relative of parents) {
    const parent = join(cwd, relative);
    try {
      if (
        !(await lstat(parent)).isDirectory() ||
        (await realpath(parent)) !== parent
      )
        throw unsupportedPath();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  try {
    const file = await lstat(join(cwd, path));
    if (!file.isFile() || file.nlink !== 1) throw unsupportedPath();
    const target = await checked(cwd, path);
    const contents = stageText(await readCheckedBytes(target));
    const oid = revision(
      await gitReadLocalText(cwd, ["hash-object", "--no-filters", "--stdin"], {
        input: contents,
      }),
    );
    return {
      oid,
      contents,
      executable: !!(target.stat.mode & 0o100),
      identity: fileIdentity(target.stat),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function inspectFileStage(
  cwd: string,
  path: string,
  checkUntracked = false,
) {
  validatePath(path);
  const head = await fileStageHead(cwd);
  const parents = parentPaths(path);
  const index = await stagedVersion(cwd, head, path, parents);
  const [headEntry, config, disk] = await settleTogether([
    headVersion(cwd, head, path, parents),
    stageConfiguration(cwd, head, path),
    workingVersion(cwd, path, parents),
  ]);
  if ((await fileStageHead(cwd)) !== head) throw changedFileStage();
  if (
    disk?.contents.includes("\r\n") &&
    (index
      ? (await trackedFileCrlfMode(cwd, path, config.autoCrlf)) !== "none"
      : untrackedFileMayConvertCrlf(config.workingAttrs, config.autoCrlf))
  )
    throw fileStageError(
      "unsupported",
      "Git の改行変換が設定されたファイルは操作できません。",
    );
  if (checkUntracked && !index && disk) {
    const untracked = pathFields(
      await gitReadLocal(cwd, [
        ...noFsmonitor,
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        path,
      ]),
    );
    if (untracked.length !== 1 || untracked[0] !== path)
      throw fileStageError(
        "unsupported",
        "Git の対象外になっているファイルは操作できません。",
      );
  }
  const work: FileVersion = disk
    ? {
        oid: disk.oid,
        mode: config.fileMode
          ? disk.executable
            ? "100755"
            : "100644"
          : (index?.mode ?? "100644"),
      }
    : null;
  return {
    state: {
      head,
      headEntry,
      index,
      work,
      diskIdentity: disk?.identity ?? null,
    },
    contents: disk?.contents,
  };
}

function stageText(bytes: Buffer) {
  if (bytes.includes(0))
    throw fileStageError("unsupported", "バイナリファイルは操作できません。");
  try {
    return text(bytes);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code ===
      "ERR_ENCODING_INVALID_ENCODED_DATA"
    )
      throw fileStageError(
        "encoding",
        "UTF-8 で読み取れないファイルは操作できません。",
        error,
      );
    throw error;
  }
}

export async function fileStageBlob(cwd: string, entry: FileVersion) {
  if (!entry) return undefined;
  const info = await gitReadLocalText(
    cwd,
    ["cat-file", "--batch-check=%(objecttype) %(objectsize)"],
    { input: entry.oid + "\n" },
  );
  const size = /^blob ([0-9]+)$/.exec(info)?.[1];
  if (size === undefined) throw Error("Git に保存された本文を読み取れません。");
  assertEditorSize(Number(size));
  return stageText(await gitReadLocal(cwd, ["cat-file", "blob", entry.oid]));
}

export async function fileStagePatch(
  path: string,
  before: string | undefined,
  after: string | undefined,
) {
  if (before === after) return "";
  const temp = await mkdtemp(join(tmpdir(), "grove-file-stage-preview-"));
  try {
    if (before !== undefined)
      await writeFile(join(temp, "before"), before, { mode: 0o600 });
    if (after !== undefined)
      await writeFile(join(temp, "after"), after, { mode: 0o600 });
    const diff = await git(temp, [
      "diff",
      "--no-index",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--text",
      "--unified=3",
      "--no-indent-heuristic",
      "--diff-algorithm=myers",
      "--output-indicator-new=+",
      "--output-indicator-old=-",
      "--output-indicator-context= ",
      "--",
      before === undefined ? "/dev/null" : "before",
      after === undefined ? "/dev/null" : "after",
    ]).catch((error: NodeJS.ErrnoException & { stdout?: Buffer }) => {
      if (Number(error.code) === 1 && Buffer.isBuffer(error.stdout))
        return error.stdout;
      throw error;
    });
    const patch = utf8(diff);
    const start = patch.indexOf("\n@@ ");
    if (start === -1) return "";
    return [
      before === undefined
        ? "--- /dev/null"
        : "--- " + JSON.stringify("a/" + path),
      after === undefined
        ? "+++ /dev/null"
        : "+++ " + JSON.stringify("b/" + path),
      patch.slice(start + 1),
    ].join("\n");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
