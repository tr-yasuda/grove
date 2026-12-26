import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import type { GitHubPull } from "./read.ts";

export const repository = z
  .string()
  .regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\/[a-zA-Z0-9_.-]+$/)
  .refine((name) => ![".", ".."].includes(name.split("/")[1]));
export const linkSchema = z.strictObject({
  repo: repository,
  number: z.int().positive(),
  ci: z.string(),
  unresolved: z.int().nonnegative().nullable(),
});
export type GitHubLink = z.infer<typeof linkSchema>;

function parseLink(body: unknown) {
  if (typeof body !== "string") return;
  try {
    return linkSchema.safeParse(JSON.parse(body)).data;
  } catch {
    return undefined;
  }
}

export function sessionLink(db: DatabaseSync, id: string) {
  const row = db.prepare("SELECT body FROM github_links WHERE sid=?").get(id);
  return row && parseLink(row.body);
}

export function links(db: DatabaseSync) {
  const valid = new Map<string, GitHubLink>();
  for (const row of db.prepare("SELECT sid,body FROM github_links").iterate()) {
    const link = parseLink(row.body);
    if (typeof row.sid === "string" && link) valid.set(row.sid, link);
  }
  return valid;
}
export function setLink(db: DatabaseSync, id: string, link: GitHubLink | null) {
  if (link === null) db.prepare("DELETE FROM github_links WHERE sid=?").run(id);
  else
    db.prepare(
      "INSERT INTO github_links(sid,body) VALUES(?,?) ON CONFLICT(sid) DO UPDATE SET body=excluded.body",
    ).run(id, JSON.stringify(linkSchema.parse(link)));
}

function ciStatus(pull: GitHubPull) {
  const checks = [...pull.checks, ...pull.runs];
  const failed = checks.find(
    (check) =>
      check.conclusion &&
      !["success", "neutral", "skipped"].includes(check.conclusion),
  );
  if (failed?.conclusion) return failed.conclusion;
  if (pull.ciIncomplete || checks.length === 0) return "—";
  const pending = checks.some(
    (check) => check.status !== "completed" || !check.conclusion,
  );
  return pending ? "pending" : "success";
}

export function pullSummary(repo: string, pull: GitHubPull): GitHubLink {
  return {
    repo,
    number: pull.number,
    ci: ciStatus(pull),
    unresolved: pull.threadsIncomplete
      ? null
      : pull.threads.filter((thread) => !thread.isResolved).length,
  };
}
