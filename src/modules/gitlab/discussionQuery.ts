import { z } from "zod";
import { GitLabReadError, type GitLabReader } from "./client.ts";
import { diffVersion, sameVersion, type DiffVersion } from "./patch.ts";

const discussionsPerPage = 20;
const repliesPerPage = 10;
const maxDiscussionPages = 24;
const maxReplyPages = 10;

const cursor = z.string().min(1).max(512);
const pageInfo = z.object({
  hasNextPage: z.boolean(),
  endCursor: cursor.nullable(),
});
const note = z.object({
  id: z
    .string()
    .regex(
      /^gid:\/\/gitlab\/(?:DiffNote|LegacyDiffNote|DiscussionNote|Note)\/[1-9][0-9]{0,18}$/,
    ),
  author: z.object({ username: z.string() }).nullable(),
  body: z.string(),
  system: z.boolean(),
  position: z.unknown(),
});
const notes = z.object({ pageInfo, nodes: z.array(note).max(repliesPerPage) });
const thread = z.object({
  id: z.string().regex(/^gid:\/\/gitlab\/Discussion\/[a-z0-9]+$/),
  resolved: z.boolean(),
  notes,
});
const discussionPage = z.object({
  data: z.object({
    project: z.object({
      mergeRequest: z.object({
        id: z.string(),
        diffRefs: z.object({
          baseSha: diffVersion.shape.base,
          startSha: diffVersion.shape.start,
          headSha: diffVersion.shape.head,
        }),
        discussions: z.object({
          pageInfo,
          nodes: z.array(thread).max(discussionsPerPage),
        }),
      }),
    }),
  }),
  errors: z.array(z.unknown()).length(0).optional(),
});
const replyPage = z.object({
  data: z.object({
    note: z.object({ discussion: thread }),
  }),
  errors: z.array(z.unknown()).length(0).optional(),
});
const noteFields = `pageInfo { hasNextPage endCursor } nodes {
  id body system author { username }
  position { positionType oldPath newPath oldLine newLine diffRefs { baseSha startSha headSha } }
}`;
const discussionQuery = `query GroveMrDiscussions($project: ID!, $iid: String!, $cursor: String) {
  project(fullPath: $project) {
    mergeRequest(iid: $iid) {
      id diffRefs { baseSha startSha headSha }
      discussions(first: ${discussionsPerPage}, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id resolved notes(first: ${repliesPerPage}) { ${noteFields} } }
      }
    }
  }
}`;
const replyQuery = `query GroveDiscussionReplies($note: NoteID!, $cursor: String!) {
  note(id: $note) {
    discussion { id resolved notes(first: ${repliesPerPage}, after: $cursor) { ${noteFields} } }
  }
}`;

type Note = z.infer<typeof note>;
export type Discussion = { id: string; resolved: boolean; notes: Note[] };

function queryPath(query: string, variables: Record<string, string | null>) {
  return (
    "/api/graphql?" +
    new URLSearchParams({ query, variables: JSON.stringify(variables) })
  );
}

function nextCursor(
  info: z.infer<typeof pageInfo>,
  seen: Set<string>,
  count: number,
) {
  if (!info.hasNextPage) return null;
  if (!count || !info.endCursor || seen.has(info.endCursor))
    throw new GitLabReadError("incomplete");
  seen.add(info.endCursor);
  return info.endCursor;
}

async function readNotes(
  get: GitLabReader,
  discussion: z.infer<typeof thread>,
  seenNotes: Set<string>,
) {
  const all: Note[] = [];
  const cursors = new Set<string>();
  let current = discussion.notes;
  for (let page = 1; page <= maxReplyPages; page++) {
    if (!current.nodes.length) throw new GitLabReadError("incomplete");
    for (const entry of current.nodes) {
      if (seenNotes.has(entry.id)) throw new GitLabReadError("incomplete");
      seenNotes.add(entry.id);
      all.push(entry);
    }
    const cursor = nextCursor(current.pageInfo, cursors, current.nodes.length);
    if (!cursor) return all;
    const { data } = await get(
      queryPath(replyQuery, { note: all[0].id, cursor }),
      replyPage,
    );
    if (
      data.data.note.discussion.id !== discussion.id ||
      data.data.note.discussion.resolved !== discussion.resolved
    )
      throw new GitLabReadError("changed");
    current = data.data.note.discussion.notes;
  }
  throw new GitLabReadError("size");
}

export async function readDiscussions(
  get: GitLabReader,
  project: string,
  number: number,
  mrId: number,
  version: DiffVersion,
) {
  const all: Discussion[] = [];
  const cursors = new Set<string>();
  const seenDiscussions = new Set<string>();
  const seenNotes = new Set<string>();
  let cursor: string | null = null;
  for (let page = 1; page <= maxDiscussionPages; page++) {
    const { data } = await get(
      queryPath(discussionQuery, { project, iid: String(number), cursor }),
      discussionPage,
    );
    const {
      id,
      diffRefs: { baseSha, startSha, headSha },
      discussions,
    } = data.data.project.mergeRequest;
    if (
      id !== `gid://gitlab/MergeRequest/${mrId}` ||
      !sameVersion(version, { base: baseSha, start: startSha, head: headSha })
    )
      throw new GitLabReadError("changed");
    if (page > 1 && !discussions.nodes.length)
      throw new GitLabReadError("incomplete");
    for (const thread of discussions.nodes) {
      if (seenDiscussions.has(thread.id))
        throw new GitLabReadError("incomplete");
      seenDiscussions.add(thread.id);
      const notes = await readNotes(get, thread, seenNotes);
      all.push({ id: thread.id, resolved: thread.resolved, notes });
    }
    cursor = nextCursor(
      discussions.pageInfo,
      cursors,
      discussions.nodes.length,
    );
    if (!cursor) return all;
  }
  throw new GitLabReadError("size");
}
