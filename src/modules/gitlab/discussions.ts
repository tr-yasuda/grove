import { createHash } from "node:crypto";
import {
  matchingLine,
  pathLabel,
  positionSchema,
  sameVersion,
  type DiffLine,
  type DiffVersion,
} from "./patch.ts";
import type { Discussion } from "./discussionQuery.ts";

type DiffLocation = {
  oldPath: string;
  newPath: string;
  lines: [DiffLine];
};
export type GitLabDiscussion = {
  id: string;
  notes: { id: string; body: string; author: string }[];
  oldPath?: string;
  newPath?: string;
  location?: DiffLocation;
  status: "current" | "outdated" | "unverified" | "resolved";
  fingerprint?: string;
};

export function matchDiscussions(
  discussions: Discussion[],
  version: DiffVersion,
  hunksByPathPair: Map<string, DiffLine[][] | undefined>,
  url: string,
) {
  const result: GitLabDiscussion[] = [];
  for (const { id, resolved, notes } of discussions) {
    const first = notes[0];
    if (first.system || first.position === null) continue;
    const position = positionSchema.safeParse(first.position).data;
    const visibleNotes = notes
      .filter((note) => !note.system)
      .map((note) => ({
        id: note.id.slice(note.id.lastIndexOf("/") + 1),
        author: note.author?.username ?? "",
        body: note.body,
      }));
    const base = {
      id,
      notes: visibleNotes,
      oldPath: position && pathLabel(position.oldPath),
      newPath: position && pathLabel(position.newPath),
    };
    if (!position || !first.body.trim()) {
      result.push({ ...base, status: "unverified" });
      continue;
    }
    const { baseSha, startSha, headSha } = position.diffRefs;
    if (
      !sameVersion(version, { base: baseSha, start: startSha, head: headSha })
    ) {
      result.push({ ...base, status: "outdated" });
      continue;
    }
    const hunks = hunksByPathPair.get(
      JSON.stringify([position.oldPath, position.newPath]),
    );
    const line = hunks && matchingLine(hunks, position);
    if (!line) {
      result.push({ ...base, status: "unverified" });
      continue;
    }
    const location: DiffLocation = {
      oldPath: position.oldPath,
      newPath: position.newPath,
      lines: [line],
    };
    if (resolved) {
      result.push({ ...base, location, status: "resolved" });
      continue;
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([url, id, version, location, visibleNotes]))
      .digest("hex");
    result.push({ ...base, location, status: "current", fingerprint });
  }
  return result;
}
