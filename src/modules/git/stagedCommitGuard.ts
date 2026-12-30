import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git, gitReadLocalText, nulFields } from "./cli.ts";
import { revision } from "./validation.ts";

type ApprovedCommit = {
  branch: string;
  head: string;
  tree: string;
  message: string;
};

// Git runs this hook while holding the ref locks. Its runtime is the shell
// that Git requires for hooks, including installations without Node on PATH.
const guard = String.raw`#!/bin/sh
set -eu
directory=${"$"}{0%/*}
pid=$(cat "$directory/git-pid") || exit 1
[ "$pid" = "$PPID" ] || exit 0
if [ "$1" = committed ] && [ -s "$directory/candidate" ]; then
  : > "$directory/committed"
fi
[ "$1" = prepared ] || exit 0
reject() {
  : > "$directory/rejected"
  exit 1
}

branch=$(cat "$directory/branch")
head=$(cat "$directory/head")
candidate=
while IFS=' ' read -r old new ref; do
  case "$ref" in
    AUTO_MERGE)
      [ -s "$directory/candidate" ] || reject
      case "$new" in ""|*[!0]*) reject ;; esac
      [ "${"$"}{#new}" = "${"$"}{#head}" ] || reject
      ;;
    "$branch")
      [ "$old" = "$head" ] && [ -z "$candidate" ] && [ ! -e "$directory/candidate" ] || reject
      [ "${"$"}{#new}" = "${"$"}{#head}" ] || reject
      case "$new" in *[!0-9a-f]*) reject ;; esac
      candidate=$new
      ;;
    *) reject ;;
  esac
done
[ -n "$candidate" ] || { [ -s "$directory/candidate" ] && exit 0; reject; }

[ "$(git symbolic-ref --quiet --no-recurse HEAD)" = "$branch" ] || reject
index=$(git rev-parse --path-format=absolute --git-path index) || reject
[ "$index" = "$directory/index" ] || reject
original=$(cat "$directory/original-path" && printf .)
original=${"$"}{original%.}
[ ! -L "$original.lock" ] && [ "$original.lock" -ef "$directory/index-lock" ] || reject
[ ! -L "$original" ] && cmp -s "$original" "$directory/original-index" || reject
admin=$(git rev-parse --absolute-git-dir) || reject
for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer; do
  [ ! -e "$admin/$state" ] || reject
done
git --no-replace-objects cat-file commit "$candidate" > "$directory/object" || reject
{
  IFS= read -r tree && [ "$tree" = "tree $(cat "$directory/tree")" ] || reject
  IFS= read -r parent && [ "$parent" = "parent $head" ] || reject
  while IFS= read -r header && [ -n "$header" ]; do
    case "$header" in parent\ *) reject ;; esac
  done
  cmp -s "$directory/message" -
} < "$directory/object" || reject
printf '%s\n' "$candidate" > "$directory/candidate"
`;

// Git always launches the editor with --edit. Check again after Git starts,
// independently of whether the repository enables individual hook events.
const checkEditor = String.raw`#!/bin/sh
set -eu
directory=${"$"}{0%/*}
pid=$(cat "$directory/git-pid") || exit 1
if [ "$pid" != "$PPID" ]; then
  unset GIT_EDITOR
  editor=$(git var GIT_EDITOR)
  exec sh -c "$editor \"\$@\"" "$editor" "$@"
fi
expected=$(printf 'command\t%s' "$(cat "$directory/hook-name")")
if ! git hook list --show-scope reference-transaction | grep -Fx -e "$expected" >/dev/null; then
  : > "$directory/unsupported"
  exit 1
fi
`;

// The launcher owns the index lock for the lifetime of Git, including when
// the desktop process exits while a user hook is running.
const holdIndexLock = String.raw`#!/bin/sh
set -eu
directory=${"$"}{0%/*}
original=$(cat "$directory/original-path" && printf .)
original=${"$"}{original%.}
lock="$original.lock"
if [ -e "$lock" ] || [ -L "$lock" ] || ! ln "$directory/index-lock" "$lock"; then
  : > "$directory/index-locked"
  exit 1
fi
cleanup() {
  if [ ! -L "$lock" ] && [ "$lock" -ef "$directory/index-lock" ]; then
    rm "$lock" || : > "$directory/cleanup-required"
  else
    : > "$directory/cleanup-required"
  fi
  if ! kill -0 "$(cat "$directory/owner-pid")" 2>/dev/null; then
    rm -rf -- "$directory"
  fi
}
trap cleanup EXIT
trap 'trap - EXIT; exit 125' HUP INT TERM
if [ -L "$lock" ] || [ ! "$lock" -ef "$directory/index-lock" ]; then
  : > "$directory/index-locked"
  exit 1
fi
if [ -L "$original" ] || ! cmp -s "$original" "$directory/original-index"; then
  : > "$directory/stale"
  exit 1
fi
# A restarted Grove may see no lock while this launcher is still starting.
# Only the parent that submitted the request can grant permission under the lock.
trap 'exit 1' PIPE
printf 'locked\n' >&3
exec 3>&-
IFS= read -r permission <&4 || exit 1
exec 4<&-
trap - PIPE
[ "$permission" = commit ] || exit 1
GIT_EDITOR=$(cat "$directory/editor-command")
export GIT_EDITOR
sh -ec 'printf "%s\n" "$$" > "$1"; shift; exec git "$@"' sh "$directory/git-pid" "$@"
`;

export class StagedCommitGuardUnavailable extends Error {
  constructor() {
    super("Git でコミット直前の照合を有効にできません。");
  }
}

function scriptCommand(directory: string, file: string) {
  return "exec '" + join(directory, file).replaceAll("'", "'\\''") + "'";
}

export async function stagedCommitGuard(
  cwd: string,
  directory: string,
  name: string,
) {
  const configuration = [
    "-c",
    `hook.${name}.event=reference-transaction`,
    "-c",
    `hook.${name}.command=${scriptCommand(directory, "verify-commit")}`,
  ];
  const hooks = await git(cwd, [
    ...configuration,
    "hook",
    "list",
    "-z",
    "--show-scope",
    "reference-transaction",
  ]).catch(() => Buffer.alloc(0));
  if (!nulFields(hooks).includes("command\t" + name))
    throw new StagedCommitGuardUnavailable();
  return configuration;
}

export async function writeStagedCommitGuard(
  directory: string,
  originalIndex: string,
  approved: ApprovedCommit,
  hookName: string,
) {
  const files = {
    branch: approved.branch,
    head: approved.head,
    tree: approved.tree,
    message: approved.message,
    "original-path": originalIndex,
    "hook-name": hookName,
    "editor-command": scriptCommand(directory, "check-editor"),
    "index-lock": "Grove staged commit\n" + directory + "\n",
    "owner-pid": String(process.pid),
  };
  for (const [name, data] of Object.entries(files))
    await writeFile(join(directory, name), data, { mode: 0o600 });
  await writeFile(join(directory, "verify-commit"), guard, { mode: 0o700 });
  await writeFile(join(directory, "check-editor"), checkEditor, {
    mode: 0o700,
  });
  const launcher = join(directory, "hold-index-lock");
  await writeFile(launcher, holdIndexLock, { mode: 0o700 });
  return launcher;
}

export async function guardedCommitInHistory(
  cwd: string,
  branch: string,
  directory: string,
) {
  const candidate = await readFile(join(directory, "candidate"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  if (candidate === undefined) return { candidate: undefined, landed: false };
  const commit = revision(candidate.trimEnd());
  const tip = revision(
    await gitReadLocalText(cwd, ["rev-parse", "--verify", branch]),
  );
  if (tip === commit) return { candidate: commit, landed: true };
  try {
    await gitReadLocalText(cwd, ["merge-base", "--is-ancestor", commit, tip]);
    return { candidate: commit, landed: true };
  } catch (error) {
    if ((error as { code?: unknown }).code !== 1) throw error;
    return { candidate: commit, landed: false };
  }
}
