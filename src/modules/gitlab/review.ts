import { z } from "zod";
import { GitLabReadError, gitLabReader, type GitLabReader } from "./client.ts";
import { readDiscussions } from "./discussionQuery.ts";
import { matchDiscussions } from "./discussions.ts";
import { diffVersion, parsePatch, pathLabel, sameVersion } from "./patch.ts";
import { gitLabOrigin } from "./project.ts";

const mergeRequestSchema = z.object({
  id: z.int().positive(),
  iid: z.int().positive(),
  project_id: z.int().positive(),
  target_project_id: z.int().positive(),
  title: z.string(),
  web_url: z.string(),
  sha: z.string(),
  changes_count: z.string(),
  updated_at: z.string().min(1),
  diff_refs: z.object({
    base_sha: diffVersion.shape.base,
    start_sha: diffVersion.shape.start,
    head_sha: diffVersion.shape.head,
  }),
});
const filesPerPage = 30;
const maxFileCount = 480;
const diffPage = z
  .array(
    z.object({
      old_path: z.string().min(1),
      new_path: z.string().min(1),
      diff: z.string(),
      new_file: z.boolean(),
      deleted_file: z.boolean(),
      renamed_file: z.boolean(),
      collapsed: z.boolean().optional(),
      too_large: z.boolean().optional(),
    }),
  )
  .max(filesPerPage);
type MergeRequest = z.infer<typeof mergeRequestSchema>;

function refs({ diff_refs: { base_sha, start_sha, head_sha } }: MergeRequest) {
  return { base: base_sha, start: start_sha, head: head_sha };
}

function targetMatches(mr: MergeRequest, url: string, number: number) {
  return (
    mr.iid === number &&
    mr.project_id === mr.target_project_id &&
    mr.web_url.toLowerCase() === url.toLowerCase() &&
    mr.sha === mr.diff_refs.head_sha
  );
}

async function readDiffs(
  get: GitLabReader,
  endpoint: string,
  mr: MergeRequest,
) {
  if (mr.changes_count === "1000+") throw new GitLabReadError("size");
  if (!/^\d+$/.test(mr.changes_count)) throw new GitLabReadError("incomplete");
  const count = Number(mr.changes_count);
  if (count > maxFileCount) throw new GitLabReadError("size");

  const files: z.infer<typeof diffPage> = [];
  const pages = Math.max(1, Math.ceil(count / filesPerPage));
  for (let page = 1; page <= pages; page++) {
    const { data, headers } = await get(
      endpoint + `/diffs?page=${page}&per_page=${filesPerPage}`,
      diffPage,
    );
    const expected = page < pages ? String(page + 1) : "";
    const next = headers.get("x-next-page");
    const total = headers.get("x-total");
    if (
      headers.get("x-page") !== String(page) ||
      headers.get("x-per-page") !== String(filesPerPage) ||
      (next !== null && next !== expected) ||
      (total !== null && Number(total) !== count) ||
      data.length !== Math.min(filesPerPage, count - files.length)
    )
      throw new GitLabReadError("incomplete");
    files.push(...data);
  }
  return files;
}

export async function readGitLabReview(project: string, number: number) {
  const get = gitLabReader();
  const url = `${gitLabOrigin}/${project}/-/merge_requests/${number}`;
  const { data: mr } = await get(
    `/api/v4/projects/${encodeURIComponent(project)}/merge_requests/${number}`,
    mergeRequestSchema,
  );
  if (!targetMatches(mr, url, number)) throw new GitLabReadError("changed");
  const version = refs(mr);
  const endpoint = `/api/v4/projects/${mr.target_project_id}/merge_requests/${number}`;
  const diffs = await readDiffs(get, endpoint, mr);
  const hunksByPathPair = new Map<string, ReturnType<typeof parsePatch>>();
  const files = diffs.map((file) => {
    const { new_path: newPath, old_path: oldPath } = file;
    const key = JSON.stringify([oldPath, newPath]);
    if (hunksByPathPair.has(key)) throw new GitLabReadError("incomplete");
    const omitted = file.collapsed || file.too_large;
    const parsedHunks = omitted ? undefined : parsePatch(file.diff);
    const valid = parsedHunks?.every((hunk) =>
      hunk.every(
        (line) =>
          (!file.deleted_file || line.newLine === undefined) &&
          (!file.new_file || line.oldLine === undefined),
      ),
    );
    hunksByPathPair.set(key, valid ? parsedHunks : undefined);
    const status = file.deleted_file
      ? "deleted"
      : file.new_file
        ? "added"
        : file.renamed_file
          ? "renamed"
          : "modified";
    return {
      oldPath: pathLabel(oldPath),
      newPath: pathLabel(newPath),
      status,
      patch: valid ? file.diff : null,
    } as const;
  });

  const discussions = await readDiscussions(
    get,
    project,
    number,
    mr.id,
    version,
  );
  const { data: current } = await get(endpoint, mergeRequestSchema);
  if (
    !targetMatches(current, url, number) ||
    current.id !== mr.id ||
    current.target_project_id !== mr.target_project_id ||
    current.changes_count !== mr.changes_count ||
    current.updated_at !== mr.updated_at ||
    !sameVersion(version, refs(current))
  )
    throw new GitLabReadError("changed");

  return {
    title: current.title,
    url,
    version,
    files,
    discussions: matchDiscussions(discussions, version, hunksByPathPair, url),
  };
}

export type GitLabReview = Awaited<ReturnType<typeof readGitLabReview>>;
