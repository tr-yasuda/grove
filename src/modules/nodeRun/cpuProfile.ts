import type { Readable } from "node:stream";
import { z } from "zod";
import { editorLines, fileTextVersion } from "../editor/location.ts";
import { read } from "../git/files.ts";
import type { NodeCpuFrame, NodeCpuProfile } from "./contract.ts";
import {
  NODE_CPU_FRAME_NAME_UNITS,
  NODE_CPU_FRAME_PATH_UNITS,
  NODE_CPU_PROFILE_BYTE_LIMIT,
  NODE_CPU_TOP_FRAME_COUNT,
} from "./cpuProfileLimits.ts";
import { inspectorLineSeparators, isNodeScriptPath } from "./source.ts";

export function captureNodeCpuProfile(stream: Readable) {
  let chunks: Buffer[] | undefined = [];
  let bytes = 0;
  let ended = false;
  stream.on("data", (chunk: Buffer) => {
    if (!chunks) return;
    bytes += chunk.length;
    if (bytes > NODE_CPU_PROFILE_BYTE_LIMIT) chunks = undefined;
    else chunks.push(chunk);
  });
  stream.once("end", () => {
    ended = true;
  });
  stream.once("error", () => {
    chunks = undefined;
  });
  return () =>
    ended && chunks && bytes
      ? Buffer.concat(chunks, bytes).toString("utf8")
      : undefined;
}

const cpuFramePayload = z.strictObject({
  functionName: z.string().max(NODE_CPU_FRAME_NAME_UNITS),
  label: z.string().max(NODE_CPU_FRAME_PATH_UNITS),
  line: z.int().nonnegative(),
  samples: z.int().positive(),
  source: z
    .strictObject({
      path: z.string().min(1).max(NODE_CPU_FRAME_PATH_UNITS),
      versions: z
        .array(z.string().regex(/^[a-f0-9]{64}$/))
        .min(1)
        .max(2),
    })
    .optional(),
});

const cpuProfilePayload = z
  .strictObject({
    totalSamples: z.int().positive(),
    frames: z.array(cpuFramePayload).min(1).max(NODE_CPU_TOP_FRAME_COUNT),
  })
  .refine(
    ({ totalSamples, frames }) =>
      frames.reduce((sum, frame) => sum + frame.samples, 0) <= totalSamples &&
      frames.every(
        (frame, index) =>
          index === 0 || frames[index - 1]!.samples >= frame.samples,
      ),
  );

export type NodeCpuWorktree = {
  session: string;
  cwd: string;
  entry: { path: string; version: string };
};

export async function readNodeCpuProfile(
  data: string,
  worktree?: NodeCpuWorktree,
): Promise<Extract<NodeCpuProfile, { kind: "ready" }> | undefined> {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return;
  }
  const parsed = cpuProfilePayload.safeParse(raw);
  if (!parsed.success) return;
  const { frames, totalSamples } = parsed.data;
  const framesByPath = new Map<
    string,
    { frame: NodeCpuFrame; versions: string[] }[]
  >();
  const visible = frames.map(({ source, ...summary }): NodeCpuFrame => {
    const frame: NodeCpuFrame = summary;
    if (source && frame.line > 0 && isNodeScriptPath(source.path)) {
      const { path, versions } = source;
      const existing = framesByPath.get(path);
      if (existing) existing.push({ frame, versions });
      else framesByPath.set(path, [{ frame, versions }]);
    }
    return frame;
  });
  if (worktree) {
    for (const [path, candidates] of framesByPath) {
      const content = await read(worktree.cwd, path).catch(() => undefined);
      if (content === undefined || inspectorLineSeparators.test(content))
        continue;
      const version = fileTextVersion(content);
      if (path === worktree.entry.path && version !== worktree.entry.version)
        continue;
      for (const { frame, versions } of candidates) {
        if (!versions.includes(version)) continue;
        const row = await editorLines(content, frame.line).next();
        if (!row.done)
          frame.location = {
            session: worktree.session,
            path,
            line: frame.line,
            version,
          };
      }
    }
  }
  return { kind: "ready", totalSamples, frames: visible };
}
