import { settleTogether } from "./settle.ts";
import {
  mkdir,
  mkdtemp,
  realpath,
  readFile,
  writeFile,
  lstat,
} from "node:fs/promises";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { nulFields, git, gitText } from "./cli.ts";
import { revision } from "./validation.ts";

// Legacy checkout names start with an eight-digit hexadecimal session prefix.
// Versioned names make a missing registration distinguishable from legacy data.
const OWNED_PREFIX = "grove-v1-";
const OWNER_RECORD = "grove-owner";
export async function root(path: string, signal?: AbortSignal) {
  return realpath(
    await gitText(path, ["rev-parse", "--show-toplevel"], undefined, signal),
  );
}

export async function createTree(
  repo: string,
  id: string,
  reserve?: (cwd: string, base: string) => void,
  startingCommit?: string,
) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id))
    throw new Error("作業ツリーの ID が無効です。");
  const repoRoot = await root(repo);
  const head = revision(
    startingCommit ??
      (await gitText(repoRoot, ["rev-parse", "--verify", "HEAD"])),
  );
  const dir = resolve(
    process.env.ADE_WORKTREES ||
      join(
        process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
        "ade",
        "worktrees",
      ),
  );
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const parent = await realpath(dir);
  const rel = relative(repoRoot, parent);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) {
    throw new Error(
      "ADE_WORKTREES にはリポジトリの外にあるディレクトリを指定してください。",
    );
  }
  const cwd = await mkdtemp(join(parent, `${OWNED_PREFIX}${id}-`));
  reserve?.(cwd, head);
  // Never recursively clean up a checkout on failure. A hook may have written files.
  await git(repoRoot, [
    "worktree",
    "add",
    "-b",
    `ade/${relative(parent, cwd)}`,
    "--",
    cwd,
    head,
  ]);
  const admin = await linkedAdmin(cwd, repoRoot);
  await writeFile(join(admin, OWNER_RECORD), basename(cwd), {
    mode: 0o600,
    flag: "wx",
  });
  return cwd;
}

async function readHead(cwd: string) {
  const [branch, head] = await Promise.all([
    gitText(cwd, ["branch", "--show-current"]),
    gitText(cwd, ["rev-parse", "--verify", "HEAD"]),
  ]);
  return { branch: branch || "(detached)", head };
}

// Porcelain emits one NUL-delimited record per checkout. Resolve HEAD
// independently if a stale registration, unborn branch or unusual path
// prevents a unique match. This is metadata, never proof of ownership.
function listedHead(records: string[][], canonicalPath: string) {
  const matches = records.filter(
    ([location]) => location === `worktree ${canonicalPath}`,
  );
  if (matches.length !== 1) return;
  const fields = matches[0];
  if (fields.some((field) => field.startsWith("prunable"))) return;
  const head = fields
    .find((field) => field.startsWith("HEAD "))
    ?.slice("HEAD ".length);
  if (!head || /^0+$/.test(head)) return;
  if (fields.includes("detached")) return { branch: "(detached)", head };
  const prefix = "branch refs/heads/";
  const branch = fields
    .find((field) => field.startsWith(prefix))
    ?.slice(prefix.length);
  if (branch) return { branch, head };
}

export async function checkoutRefs(cwd: string) {
  const [refs, worktrees, canonicalPath] = await Promise.all([
    gitText(cwd, [
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads",
      "refs/remotes",
    ]),
    gitText(cwd, ["worktree", "list", "--porcelain", "-z"]),
    realpath(cwd),
  ]);
  const records = worktrees
    .split("\0\0")
    .filter(Boolean)
    .map((record) => record.split("\0"));
  const { branch, head } =
    listedHead(records, canonicalPath) ?? (await readHead(cwd));
  return {
    branch,
    head: revision(head),
    branches: refs.split("\n").filter(Boolean),
    trees: records
      .filter(([location]) => location.startsWith("worktree "))
      .map(([location]) => location.slice("worktree ".length)),
  };
}

// For callers without an immutable snapshot, query the live working tree.
export async function info(cwd: string) {
  const [metadata, listedFiles, deletedFiles] = await Promise.all([
    checkoutRefs(cwd),
    git(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]),
    git(cwd, ["ls-files", "--deleted", "-z"]),
  ]);

  const files = new Set(nulFields(listedFiles));
  for (const file of nulFields(deletedFiles)) files.delete(file);

  return { ...metadata, files: [...files] };
}

// The linked checkout must point at a private worktree admin directory, and
// that directory must point back to this checkout. Shared object storage alone
// does not distinguish siblings in the same repository.
async function linkedAdmin(cwd: string, repo: string, signal?: AbortSignal) {
  const gitDirectory = async (path: string, option: string) => {
    if ((await root(path, signal)) !== resolve(path))
      throw new Error("作業ツリーのルートが移動しました。");
    return realpath(
      await gitText(
        path,
        ["rev-parse", "--path-format=absolute", option],
        undefined,
        signal,
      ),
    );
  };
  const [admin, common] = await settleTogether([
    gitDirectory(cwd, "--absolute-git-dir"),
    gitDirectory(repo, "--git-common-dir"),
  ]);
  if (
    dirname(admin) !== join(common, "worktrees") ||
    resolve(cwd) === resolve(repo)
  ) {
    throw new Error(
      "このセッションの作業ツリーは、選択したリポジトリに属していません。",
    );
  }
  const checkoutLink = resolve(cwd, ".git");
  const adminPath = async (record: string) =>
    resolve(
      admin,
      (
        await readFile(join(admin, record), { encoding: "utf8", signal })
      ).replace(/\r?\n$/, ""),
    );
  const [backLink, commonLink] = await settleTogether([
    adminPath("gitdir"),
    adminPath("commondir"),
  ]);
  if (
    backLink !== checkoutLink ||
    (await realpath(commonLink)) !== common ||
    !(await lstat(checkoutLink)).isFile()
  ) {
    throw new Error("このセッションの作業ツリーが Git に登録されていません。");
  }
  return admin;
}

// Branch and HEAD may legitimately change. A remove/re-add at the same path
// loses the private record, so a new checkout cannot inherit an old session.
export async function assertOwner(
  cwd: string,
  repo: string,
  expectedPrefix?: string,
  policy: "session" | "require-record" = "session",
  signal?: AbortSignal,
) {
  const admin = await linkedAdmin(cwd, repo, signal);
  const name = basename(cwd);
  const versioned = name.startsWith(OWNED_PREFIX);
  if (expectedPrefix !== undefined) {
    const matches = versioned
      ? name.startsWith(`${OWNED_PREFIX}${expectedPrefix}-`)
      : /^([0-9a-f]{8})-.+$/.exec(name)?.[1] === expectedPrefix;
    if (!matches) throw Error("作業ツリーの ID が一致しません。");
  }
  // Pending registrations and disk scans require a private record even if
  // the checkout happens to have a matching legacy session prefix.
  if (!versioned && policy === "session") return;
  if (!versioned) throw Error("作業ツリーの所有情報を確認できません。");
  const owner = await readFile(join(admin, OWNER_RECORD), {
    encoding: "utf8",
    signal,
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (owner !== name)
    throw new Error(
      "作業ツリーの所有情報が一致しません。新しいセッションを作成してください。",
    );
}

// Resolve only a listed branch to an immutable object before using it for comparisons.
export async function branchTip(cwd: string, name: string) {
  const refs = await gitText(cwd, [
    "for-each-ref",
    "--format=%(refname:short)%09%(objectname)%09%(subject)",
    "refs/heads",
    "refs/remotes",
  ]);
  for (const row of refs.split("\n")) {
    const [label, hash, ...subject] = row.split("\t");
    if (label === name)
      return { hash: revision(hash), subject: subject.join("\t") };
  }
  throw Error("ブランチが見つかりません。");
}

// An interrupted checkout can outlive the commit referenced by its journal.
// A tree object is a valid revision but not a valid session starting commit.
export async function assertBaseCommit(cwd: string, base: string) {
  const message = "セッションの基準コミットを確認できません。";
  let kind: string;
  try {
    kind = await gitText(cwd, ["cat-file", "-t", revision(base)]);
  } catch (cause) {
    throw Error(message, { cause });
  }
  if (kind !== "commit") throw Error(message);
}
