import { randomUUID } from "node:crypto";
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { Session } from "../sessions/session.ts";
import { assertOwner } from "../git/worktrees.ts";
import type { LanguageServerConfig } from "./contracts.ts";

export async function verifyCheckout({ cwd, repo, archived }: Session) {
  if (archived) throw Error("Worktree unavailable");
  await assertOwner(cwd, repo);
  return checkoutIdentity(cwd);
}

export function checkoutIdentity(cwd: string) {
  const real = realpathSync(cwd);
  const stats = lstatSync(real, { bigint: true });
  if (real !== resolve(cwd) || !stats.isDirectory())
    throw Error("Worktree changed");
  return [stats.dev, stats.ino, stats.birthtimeNs].join(":");
}

export function executableIdentity(executable: string) {
  const real = realpathSync(executable);
  const stats = lstatSync(real, { bigint: true });
  if (!stats.isFile()) throw Error("Executable unavailable");
  accessSync(real, constants.X_OK);
  return {
    path: real,
    identity: [
      stats.dev,
      stats.ino,
      stats.mode,
      stats.size,
      stats.mtimeNs,
      stats.ctimeNs,
    ].join(":"),
  };
}

export type Approval = {
  token: string;
  cwd: string;
  checkout: string;
  requestedExecutable: string;
  executableVersion: string;
  angularProject?: { cwd: string; identity: string };
  config: LanguageServerConfig;
  expires: number;
};

const APPROVAL_LIFETIME_MS = 120_000;

export async function prepareApproval(
  session: Session,
  config: LanguageServerConfig,
): Promise<Approval> {
  const checkout = await verifyCheckout(session);
  const executable = executableIdentity(config.executable);
  const project =
    config.angularProject && resolve(session.cwd, config.angularProject);
  return {
    ...(project && {
      angularProject: { cwd: project, identity: checkoutIdentity(project) },
    }),
    token: randomUUID(),
    cwd: session.cwd,
    checkout,
    requestedExecutable: config.executable,
    executableVersion: executable.identity,
    config: { ...config, executable: executable.path },
    expires: Date.now() + APPROVAL_LIFETIME_MS,
  };
}

export async function verifyApproval(session: Session, approval: Approval) {
  if (
    approval.cwd !== session.cwd ||
    Date.now() > approval.expires ||
    (await verifyCheckout(session)) !== approval.checkout
  )
    throw Error("Worktree changed");
  verifyExecutable(approval);
  verifyAngularProject(approval);
}

export function verifyExecutable(approval: Approval) {
  const executable = executableIdentity(approval.requestedExecutable);
  if (
    executable.path !== approval.config.executable ||
    executable.identity !== approval.executableVersion
  )
    throw Error("Executable changed");
}

export function verifyAngularProject({ angularProject }: Approval) {
  if (
    angularProject &&
    checkoutIdentity(angularProject.cwd) !== angularProject.identity
  )
    throw Error("Angular project changed");
}
