import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { git, gitReadLocal, gitReadLocalText, nulFields } from "../git/cli.ts";
import { revision } from "../git/validation.ts";

export function objectReader(
  cwd: string,
  {
    prefix = [],
    localOnly = false,
  }: { prefix?: string[]; localOnly?: boolean } = {},
) {
  return (
    args: string[],
    { input, signal }: { input?: string; signal?: AbortSignal } = {},
  ) => git(cwd, [...prefix, ...args], undefined, input, signal, localOnly);
}

export type ObjectReader = ReturnType<typeof objectReader>;

async function replacementRefs(cwd: string) {
  const refs = await gitReadLocalText(cwd, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    "refs/replace/",
  ]);
  if (!refs) return refs;
  const enabled = await gitReadLocalText(cwd, [
    "config",
    "--type=bool",
    "--default=true",
    "--get",
    "core.useReplaceRefs",
  ]);
  return enabled === "true" ? refs : "";
}

function noGitValue(error: unknown) {
  if (error instanceof Error && "code" in error && error.code === 1)
    return Buffer.alloc(0);
  throw error;
}

async function diffConfig(cwd: string) {
  const output = await git(cwd, [
    "config",
    "--null",
    "--get-regexp",
    "^(diff\\.(ignoresubmodules|orderfile|renamelimit)|submodule\\..+\\.ignore|core\\.maxtreedepth)$",
  ]).catch(noGitValue);
  return nulFields(output).flatMap((entry) => ["-c", entry.replace("\n", "=")]);
}

export async function withPinnedGit<T>(
  cwd: string,
  run: (read: ObjectReader) => Promise<T>,
) {
  const replacements = await replacementRefs(cwd);
  const inspect = async (read: ObjectReader) => {
    const result = await run(read);
    if ((await replacementRefs(cwd)) !== replacements)
      throw Error("解析中に Git の置換参照が変わりました。");
    return result;
  };
  if (!replacements)
    return inspect(objectReader(cwd, { prefix: ["--no-replace-objects"] }));

  const [format, objects, diffOptions, gitmodulesIndex, head] =
    await Promise.all([
      gitReadLocalText(cwd, ["rev-parse", "--show-object-format"]),
      gitReadLocalText(cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "objects",
      ]),
      diffConfig(cwd),
      gitReadLocal(cwd, ["ls-files", "--stage", "-z", "--", ".gitmodules"]),
      gitReadLocal(cwd, ["rev-parse", "--quiet", "--verify", "HEAD"]).catch(
        noGitValue,
      ),
    ]);
  if ((format !== "sha1" && format !== "sha256") || !isAbsolute(objects))
    throw Error("Git のオブジェクト形式と保存先を確認できません。");

  const view = await mkdtemp(join(tmpdir(), "grove-impact-git-"));
  try {
    await git(view, [
      "-c",
      "init.defaultRefFormat=files",
      "init",
      "--quiet",
      "--bare",
      "--template=",
      `--object-format=${format}`,
    ]);
    // An embedded newline in the object directory would add another
    // entry if its original path were written to Git's alternates file.
    await symlink(objects, join(view, "source-objects"), "dir");
    await writeFile(
      join(view, "objects", "info", "alternates"),
      "../source-objects\n",
    );
    await writeFile(join(view, "packed-refs"), replacements + "\n");
    const read = objectReader(cwd, {
      prefix: [
        `--git-dir=${view}`,
        `--work-tree=${cwd}`,
        "-c",
        "core.useReplaceRefs=true",
        ...diffOptions,
      ],
      localOnly: true,
    });
    // Git checks the working copy first, then the index and HEAD. An
    // unmerged .gitmodules prevents Git from using any of those copies.
    if (gitmodulesIndex.length)
      await read(["update-index", "-z", "--index-info"], {
        input: gitmodulesIndex.toString("utf8"),
      });
    if (head.length)
      await writeFile(
        join(view, "HEAD"),
        revision(head.toString("ascii").trim()) + "\n",
      );
    return await inspect(read);
  } finally {
    await rm(view, { recursive: true, force: true });
  }
}
