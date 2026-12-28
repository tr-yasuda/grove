import { lstat } from "node:fs/promises";
import { join, posix } from "node:path";
import { checked, fileIdentity } from "../git/files.ts";
import type { LanguageServerConfig } from "./contracts.ts";
import { locations } from "./responses.ts";

export function languageForDocument(
  config: LanguageServerConfig,
  path: string,
) {
  const project = config.angularProject;
  if (project === undefined) {
    if (path.endsWith(config.suffix)) return config.language;
  } else if (project === "." || path.startsWith(project + "/")) {
    if (path.endsWith(".ts")) return "typescript";
    if (path.endsWith(".html")) return "html";
  }
}

export async function inAngularProject(
  cwd: string,
  project: string,
  path: string,
) {
  if (project !== "." && !path.startsWith(project + "/")) return false;
  for (
    let folder = posix.dirname(path);
    folder !== project;
    folder = posix.dirname(folder)
  ) {
    try {
      await lstat(join(cwd, folder, "package.json"));
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

export type AngularTemplateOwner = { path: string; version: string };

export async function angularTemplateOwner(
  result: unknown,
  cwd: string,
  project: string,
  requestedAt: number,
  signal: AbortSignal,
): Promise<AngularTemplateOwner | undefined> {
  const candidates = new Set(
    locations(result, cwd).targets.map(({ path }) => path),
  );
  for (const path of candidates) {
    if (signal.aborted || Date.now() < requestedAt) return;
    if (!path.endsWith(".ts") || !(await inAngularProject(cwd, project, path)))
      continue;
    const owner = await checked(cwd, path).catch(() => undefined);
    if (owner && !signal.aborted && owner.stat.ctimeMs < requestedAt)
      return { path, version: fileIdentity(owner.stat) };
  }
}

async function angularTemplateOwnerIsCurrent(
  cwd: string,
  project: string,
  owner: AngularTemplateOwner,
) {
  if (!(await inAngularProject(cwd, project, owner.path))) return false;
  const file = await checked(cwd, owner.path).catch(() => undefined);
  return file !== undefined && fileIdentity(file.stat) === owner.version;
}

export async function angularDocumentInScope(
  cwd: string,
  project: string,
  path: string,
  owner?: AngularTemplateOwner,
) {
  return (
    (await inAngularProject(cwd, project, path)) &&
    (owner === undefined ||
      (await angularTemplateOwnerIsCurrent(cwd, project, owner)))
  );
}
