import type { Store } from "../../store.ts";
import { GitLabReadError, type GitLabIssue } from "./client.ts";
import { gitLabProjects } from "./project.ts";
import { readGitLabReview, type GitLabReview } from "./review.ts";

function issue(error: unknown, fallback: GitLabIssue) {
  return { issue: error instanceof GitLabReadError ? error.issue : fallback };
}

function locationLabel(path: string, lines: number[]) {
  const first = lines[0];
  const last = lines.at(-1);
  if (first === undefined) return undefined;
  const safePath = /[\p{Cc}\p{Cf}]/u.test(path) ? JSON.stringify(path) : path;
  return `${safePath}:${first}${first === last ? "" : `–${last}`}`;
}

const maxDraftBytes = 128 * 1024;

function draftFor(
  review: GitLabReview,
  selection: string[],
  locale: "ja" | "en",
) {
  const english = locale === "en";
  const version = review.version;
  const findings = selection.map((fingerprint) => {
    const discussion = review.discussions.find(
      (item) => item.fingerprint === fingerprint,
    );
    if (!discussion?.location || discussion.status !== "current")
      throw new GitLabReadError("changed");
    const { oldPath, newPath, lines } = discussion.location;
    const before = locationLabel(
      oldPath,
      lines.flatMap((line) =>
        line.oldLine === undefined ? [] : [line.oldLine],
      ),
    );
    const after = locationLabel(
      newPath,
      lines.flatMap((line) =>
        line.newLine === undefined ? [] : [line.newLine],
      ),
    );
    return [
      review.url + "#note_" + discussion.notes[0].id,
      before && `${english ? "Before" : "変更前"} ${before}`,
      after && `${english ? "After" : "変更後"} ${after}`,
      oldPath !== newPath &&
        `${english ? "Rename" : "改名"} ${JSON.stringify(oldPath)} → ${JSON.stringify(newPath)}`,
      lines.map((line) => line.marker + line.text).join("\n"),
      ...discussion.notes.map((note) =>
        note.body
          .split("\n")
          .map((line) => "> " + line)
          .join("\n"),
      ),
    ]
      .filter(Boolean)
      .join("\n");
  });
  const draft = [
    `GitLab MR ${review.url}`,
    `${english ? "Diff version" : "差分版"} · base ${version.base} · start ${version.start} · head ${version.head}`,
    english
      ? "Review the findings below and verify the referenced lines against the session's worktree before making changes."
      : "以下の指摘を確認し、セッションの作業ツリーで対象箇所を照合してから修正してください。",
    english
      ? "The excerpt for each finding shows one verified line. Check GitLab for the full range of multiline comments."
      : "抜粋は会話ごとに取得した1行です。複数行の指摘は GitLab で範囲を確認してください。",
    ...findings,
  ].join("\n\n");
  if (Buffer.byteLength(draft) > maxDraftBytes)
    throw new GitLabReadError("draft-size");
  return draft;
}

export function gitLabApi(store: Store) {
  async function projects(id: string) {
    try {
      return await gitLabProjects(store.get(id));
    } catch {
      throw new GitLabReadError("remote");
    }
  }

  async function requireProject(id: string, project: string) {
    if (!(await projects(id)).includes(project))
      throw new GitLabReadError("remote");
  }

  return {
    async gitlabProjects(id: string) {
      try {
        return await projects(id);
      } catch (error) {
        return issue(error, "remote");
      }
    },
    async gitlabReview(id: string, project: string, number: number) {
      try {
        await requireProject(id, project);
        const review = await readGitLabReview(project, number);
        await requireProject(id, project);
        return review;
      } catch (error) {
        return issue(error, "request");
      }
    },
    async gitlabDraft(
      id: string,
      project: string,
      number: number,
      selection: string[],
      locale: "ja" | "en",
    ) {
      try {
        await requireProject(id, project);
        if (store.get(id).archived) throw new GitLabReadError("archived");
        const review = await readGitLabReview(project, number);
        await requireProject(id, project);
        if (store.get(id).archived) throw new GitLabReadError("archived");
        return draftFor(review, selection, locale);
      } catch (error) {
        return issue(error, "request");
      }
    },
  };
}
