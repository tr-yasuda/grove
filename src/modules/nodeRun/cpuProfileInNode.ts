import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { Session, type Profiler } from "node:inspector";
import { basename, isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";
import {
  NODE_CPU_FRAME_NAME_UNITS,
  NODE_CPU_FRAME_PATH_UNITS,
  NODE_CPU_PROFILE_BYTE_LIMIT,
  NODE_CPU_PROFILE_ENV,
  NODE_CPU_PROFILE_FD,
  NODE_CPU_TOP_FRAME_COUNT,
} from "./cpuProfileLimits.ts";
import { inspectorLineSeparators, isNodeScriptPath } from "./source.ts";

function sourceVersion(source: string) {
  return createHash("sha256").update(source).digest("hex");
}

function scriptPath(url: string) {
  try {
    if (url.startsWith("file:")) return fileURLToPath(url);
    if (isAbsolute(url)) return url;
  } catch {
    return;
  }
}

export function topFrames(profile: Profiler.Profile) {
  // V8 can record samples without incrementing hitCount. Count the same
  // samples used for the denominator shown in the run result.
  const samplesByNode = new Map<number, number>();
  for (const id of profile.samples ?? [])
    samplesByNode.set(id, (samplesByNode.get(id) ?? 0) + 1);

  const byFunction = new Map<
    string,
    { callFrame: Profiler.ProfileNode["callFrame"]; samples: number }
  >();
  for (const { id, callFrame } of profile.nodes) {
    const samples = samplesByNode.get(id);
    if (samples === undefined) continue;
    const { scriptId, url, lineNumber, columnNumber, functionName } = callFrame;
    const key = JSON.stringify([
      scriptId,
      url,
      lineNumber,
      columnNumber,
      functionName,
    ]);
    const previous = byFunction.get(key);
    if (previous) previous.samples += samples;
    else byFunction.set(key, { callFrame, samples });
  }
  return [...byFunction.values()]
    .sort((a, b) => b.samples - a.samples)
    .slice(0, NODE_CPU_TOP_FRAME_COUNT);
}

function loadedSourceVersions(inspector: Session, scriptId: string): string[] {
  let versions: string[] = [];
  inspector.post("Debugger.getScriptSource", { scriptId }, (error, result) => {
    const source = result?.scriptSource;
    if (error || source === undefined || inspectorLineSeparators.test(source))
      return;
    versions = [sourceVersion(source)];
    // V8 can receive the script after Node strips its UTF-8 BOM.
    if (!source.startsWith("\uFEFF"))
      versions.push(sourceVersion("\uFEFF" + source));
  });
  return versions;
}

function recordCpuProfile() {
  const cwd = process.cwd();
  const inspector = new Session();
  const scripts = new Set<string>();
  inspector.connect();
  inspector.on("Debugger.scriptParsed", ({ params }) => {
    if (
      params.hasSourceURL ||
      params.startLine !== 0 ||
      params.startColumn !== 0
    )
      return;
    scripts.add(params.scriptId);
  });
  inspector.post("Debugger.enable");
  inspector.post("Profiler.enable");
  inspector.post("Profiler.start");

  process.once("exit", () => {
    // The local Inspector delivers Profiler.stop and getScriptSource in this
    // call. Node will not run an asynchronous callback after its exit event.
    inspector.post("Profiler.stop", (error, result) => {
      if (error || !result?.profile.samples?.length) return;
      const sourceVersions = new Map<string, string[]>();
      const frames = topFrames(result.profile).map(({ callFrame, samples }) => {
        const { url, lineNumber, scriptId } = callFrame;
        const file = scriptPath(url);
        const path = file ? relative(cwd, file) : "";
        const inWorktree =
          path !== "" &&
          !isAbsolute(path) &&
          path !== ".." &&
          !path.startsWith(".." + sep);
        const label = file
          ? inWorktree
            ? path
            : basename(file)
          : url.startsWith("node:")
            ? url
            : "";
        let versions: string[] | undefined;
        if (
          inWorktree &&
          path.length <= NODE_CPU_FRAME_PATH_UNITS &&
          isNodeScriptPath(path) &&
          lineNumber >= 0 &&
          scripts.has(scriptId)
        ) {
          if (!sourceVersions.has(scriptId))
            sourceVersions.set(
              scriptId,
              loadedSourceVersions(inspector, scriptId),
            );
          versions = sourceVersions.get(scriptId);
        }
        return {
          functionName: callFrame.functionName.slice(
            0,
            NODE_CPU_FRAME_NAME_UNITS,
          ),
          label: label.slice(0, NODE_CPU_FRAME_PATH_UNITS),
          line: lineNumber + 1,
          samples,
          ...(versions?.length && { source: { path, versions } }),
        };
      });
      const payload = JSON.stringify({
        totalSamples: result.profile.samples.length,
        frames,
      });
      if (Buffer.byteLength(payload) > NODE_CPU_PROFILE_BYTE_LIMIT) return;
      try {
        writeFileSync(NODE_CPU_PROFILE_FD, payload);
      } catch {
        // Failure to send the profile must preserve the program's exit code.
      }
    });
    inspector.disconnect();
  });
}

if (isMainThread && process.env[NODE_CPU_PROFILE_ENV] === "1") {
  // Child processes can inherit the preload argument through process.execArgv.
  delete process.env[NODE_CPU_PROFILE_ENV];
  recordCpuProfile();
}
