import { z } from "zod";
import { textVersion } from "./textVersion.ts";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const lineBookmarkAnchor = z.object({
  line: z.int().positive(),
  documentVersion: digest,
  lineVersion: digest,
});
export type LineBookmarkAnchor = z.infer<typeof lineBookmarkAnchor>;

export async function captureLineBookmark(
  text: string,
  line: number,
): Promise<LineBookmarkAnchor> {
  const anchor = (await captureLineBookmarks(text, [line])).get(line);
  if (!anchor) throw RangeError("Line bookmark is outside the editor");
  return anchor;
}

export async function captureLineBookmarks(
  text: string,
  lineNumbers: readonly number[],
) {
  const lines = editorLines(text);
  const targets = new Map<number, string>();
  for (const line of lineNumbers) {
    const target = lines[line - 1];
    if (target === undefined) continue;
    targets.set(line, target);
  }
  const anchors = new Map<number, LineBookmarkAnchor>();
  if (!targets.size) return anchors;
  const documentVersion = await textVersion(text);
  const versions = new Map<string, string>();
  for (const [line, target] of targets) {
    const lineVersion = versions.get(target) ?? (await textVersion(target));
    versions.set(target, lineVersion);
    anchors.set(line, {
      line,
      documentVersion,
      lineVersion,
    });
  }
  return anchors;
}

type Lookup = {
  anchor: LineBookmarkAnchor;
  prepared?: { version: string; anchor?: LineBookmarkAnchor };
};

export async function locateLineBookmark(
  text: string,
  lookup: Lookup,
  signal?: AbortSignal,
) {
  return (
    await locateLineBookmarks(text, new Map([["target", lookup]]), signal)
  ).get("target");
}

export async function locateLineBookmarks(
  text: string,
  requested: ReadonlyMap<string, Lookup>,
  signal?: AbortSignal,
) {
  const lines = editorLines(text);
  const version = await textVersion(text);
  signal?.throwIfAborted();
  const lineVersions = new Map<string, string>();
  const matches = new Map<string, number>();
  for (const [id, { anchor, prepared }] of requested) {
    const target = prepared?.version === version ? prepared.anchor : anchor;
    if (target?.documentVersion !== version) continue;
    const line = lines[target.line - 1];
    if (line === undefined) continue;
    const digest = lineVersions.get(line) ?? (await textVersion(line));
    signal?.throwIfAborted();
    lineVersions.set(line, digest);
    if (digest === target.lineVersion) matches.set(id, target.line);
  }
  return matches;
}

function editorLines(text: string) {
  return text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
}
