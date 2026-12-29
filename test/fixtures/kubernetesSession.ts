import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Service } from "../../src/service.ts";
import { testGitIdentity } from "./gitIdentity.ts";

export function fixtureKubernetesSession(
  service: Service,
  root: string,
  session: string,
) {
  const repo = join(root, "receipts-service");
  process.env.ADE_WORKTREES = join(root, "trees");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(
    join(repo, "incident.md"),
    "Investigate receipts container restarts.\n",
  );
  git("add", "incident.md");
  git(...testGitIdentity, "commit", "-qm", "Isolated receipts fixture");
  return service.api.create(repo, session);
}
