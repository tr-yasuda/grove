import { z } from "zod";
import { gitText } from "../git/cli.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import type { Session } from "../sessions/session.ts";

export const gitLabOrigin = "https://gitlab.com";
export const gitLabProject = z
  .string()
  .max(512)
  .regex(/^[a-z\d_][a-z\d_.-]*(?:\/[a-z\d_][a-z\d_.-]*)+$/i);
export const gitLabMrNumber = z.int().positive();
export const gitLabDraftSelection = z
  .array(z.string().regex(/^[a-f0-9]{64}$/))
  .min(1)
  .max(480)
  .refine((ids) => new Set(ids).size === ids.length);

export function gitLabProjectFromRemote(url: string) {
  const match =
    /^(?:https:\/\/(?:(?<namespace>[a-z\d_][a-z\d_.-]*)@)?gitlab\.com(?::443)?\/|git@gitlab\.com:|ssh:\/\/git@gitlab\.com(?::22)?\/|ssh:\/\/git@altssh\.gitlab\.com:443\/)(?<path>.+?)(?:\.git)?\/?$/i.exec(
      url,
    );
  const project = gitLabProject.safeParse(match?.groups?.path).data;
  const namespace = match?.groups?.namespace;
  if (
    namespace &&
    !project?.toLowerCase().startsWith(namespace.toLowerCase() + "/")
  )
    return undefined;
  return project;
}

export async function gitLabProjects(session: Session) {
  const { cwd, repo, id } = session;
  return withWorktreeLock(cwd, async () => {
    await assertOwner(cwd, repo, id.slice(0, 8));
    const names = (await gitText(cwd, ["remote"])).split("\n").filter(Boolean);
    const projects = new Set<string>();
    for (const name of names) {
      const url = await gitText(cwd, ["remote", "get-url", "--", name]);
      const project = gitLabProjectFromRemote(url);
      if (project) projects.add(project);
    }
    return [...projects];
  });
}
