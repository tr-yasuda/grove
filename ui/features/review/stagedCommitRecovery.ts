export type StagedCommitTarget = {
  branch: string;
  head: string;
  tree: string;
};

function recoveryKey(session: string) {
  return "grove.stagedCommitRecovery." + session;
}

export function readStagedCommitRecovery(
  session: string,
): StagedCommitTarget | undefined {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(recoveryKey(session)) ?? "null",
    );
    if (
      saved &&
      typeof saved === "object" &&
      "branch" in saved &&
      typeof saved.branch === "string" &&
      saved.branch.startsWith("refs/heads/ade/") &&
      "head" in saved &&
      typeof saved.head === "string" &&
      /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(saved.head) &&
      "tree" in saved &&
      typeof saved.tree === "string" &&
      saved.tree.length === saved.head.length &&
      /^[0-9a-f]+$/.test(saved.tree)
    )
      return { branch: saved.branch, head: saved.head, tree: saved.tree };
  } catch {
    return;
  }
}

export function writeStagedCommitRecovery(
  session: string,
  target?: StagedCommitTarget,
) {
  try {
    if (target)
      localStorage.setItem(recoveryKey(session), JSON.stringify(target));
    else localStorage.removeItem(recoveryKey(session));
    return true;
  } catch {
    return false;
  }
}
