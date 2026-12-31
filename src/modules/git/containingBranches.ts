import { gitReadLocal, gitReadLocalText } from "./cli.ts";
import { pathFields } from "./pathFields.ts";
import { revision } from "./validation.ts";

const localPrefix = "refs/heads/";
const remotePrefix = "refs/remotes/";

function isBranch(name: string) {
  return name.startsWith(localPrefix) || name.startsWith(remotePrefix);
}

export async function containingBranches(
  cwd: string,
  commit: string,
  signal: AbortSignal,
): Promise<{ local: string[]; remote: string[]; shallow: boolean }> {
  const id = revision(commit);
  const [shallow, resolvedCommit] = (
    await gitReadLocalText(
      cwd,
      [
        "rev-parse",
        "--is-shallow-repository",
        "--verify",
        "--end-of-options",
        id + "^{commit}",
      ],
      { signal },
    )
  ).split("\n");
  if (resolvedCommit !== id)
    throw Error("Git の完全なコミット ID を指定してください。");

  // --contains silently omits refs whose tip object is missing. Check the tips without walking their history.
  await gitReadLocal(
    cwd,
    ["rev-list", "--max-count=0", "--branches", "--remotes"],
    { signal, ignoreGrafts: true },
  ).catch(() => {
    signal.throwIfAborted();
    throw Error("ブランチの先端をローカルで確認できません。");
  });

  const refs = await gitReadLocal(
    cwd,
    [
      // Git treats an empty alternate shallow file as a full history even if another fetch adds a boundary.
      ...(shallow === "false" ? ["--shallow-file", ""] : []),
      "for-each-ref",
      "--contains=" + id,
      "--format=%(refname)%00%(symref)",
      localPrefix,
      remotePrefix,
    ],
    { signal, ignoreGrafts: true },
  );
  // Git ref names cannot contain an LF.
  for (let index = 0; index < refs.length; index++) {
    if (refs[index] === 10) refs[index] = 0;
  }
  const fields = pathFields(refs);
  const local: string[] = [];
  const remote: string[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    const target = fields[index + 1];
    const alias = typeof target === "string" ? target : target.escaped;
    if (isBranch(alias)) continue;
    const ref = fields[index];
    // %(symref) follows chains. For a tag-backed branch, keep only its direct name.
    if (alias && typeof ref === "string") {
      const direct = await gitReadLocal(
        cwd,
        ["symbolic-ref", "--no-recurse", ref],
        { signal },
      );
      if (isBranch(direct.toString("latin1"))) continue;
    }
    const name = typeof ref === "string" ? ref : ref.escaped;
    if (name.startsWith(localPrefix))
      local.push(name.slice(localPrefix.length));
    if (name.startsWith(remotePrefix))
      remote.push(name.slice(remotePrefix.length));
  }
  return { local, remote, shallow: shallow === "true" };
}
