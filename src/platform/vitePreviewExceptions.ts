import { z } from "zod";
import {
  isInlinePreviewMap,
  mappedPreviewSource,
  MAX_PREVIEW_SCRIPT_UNITS,
  previewScriptPath,
  type PreviewSourceLocation,
} from "../modules/vitePreview/exceptionSource.ts";

const MAX_TRACKED_CONTEXTS = 256;
const MAX_TRACKED_SCRIPTS = 4096;
const scriptId = z.string().min(1).max(32);
const contextId = z.int().positive();
const scriptParsed = z.object({
  scriptId,
  url: z.string(),
  embedderName: z.string(),
  startLine: z.literal(0),
  startColumn: z.literal(0),
  executionContextId: contextId,
  length: z.int().positive().max(MAX_PREVIEW_SCRIPT_UNITS),
  hasSourceURL: z.literal(false).optional(),
  isLiveEdit: z.literal(false).optional(),
  sourceMapURL: z.string(),
});
const exceptionThrown = z.object({
  exceptionDetails: z.object({
    scriptId: scriptId.optional(),
    executionContextId: contextId,
    lineNumber: z.int().nonnegative(),
    columnNumber: z.int().nonnegative(),
  }),
});
const contextCreated = z.object({
  context: z.object({
    id: contextId,
    auxData: z.object({ isDefault: z.literal(true) }),
  }),
});
const contextDestroyed = z.object({ executionContextId: contextId });
const scriptBody = z.object({ scriptSource: z.string() });

type ExceptionSource = {
  read: () => Promise<PreviewSourceLocation | undefined>;
};
type ObservedException = { context?: number; source?: ExceptionSource };

export function observeVitePreviewExceptions(
  debug: Pick<Electron.Debugger, "sendCommand">,
  endpoint: Parameters<typeof previewScriptPath>[1],
  exception: () => void,
) {
  const contexts = new Set<number>();
  const scripts = new Map<
    string,
    { path: string; context: number; length: number }
  >();
  let latest: ObservedException | undefined;

  function clear() {
    latest = undefined;
    scripts.clear();
    contexts.clear();
  }

  function exceptionAt(payload: unknown): ObservedException {
    const reported = exceptionThrown.safeParse(payload);
    if (!reported.success) return {};
    const { scriptId, executionContextId, lineNumber, columnNumber } =
      reported.data.exceptionDetails;
    const script = scriptId && scripts.get(scriptId);
    if (!script || script.context !== executionContextId)
      return { context: executionContextId };
    const source: ExceptionSource = {
      async read() {
        if (latest?.source !== source) return;
        try {
          const body = scriptBody.safeParse(
            await debug.sendCommand("Debugger.getScriptSource", { scriptId }),
          );
          if (
            latest?.source !== source ||
            !body.success ||
            body.data.scriptSource.length !== script.length
          )
            return;
          return mappedPreviewSource(
            body.data.scriptSource,
            script.path,
            endpoint.cwd,
            lineNumber,
            columnNumber,
          );
        } catch {
          return;
        }
      },
    };
    return { context: executionContextId, source };
  }

  function message(method: string, payload: unknown) {
    switch (method) {
      case "Runtime.executionContextCreated": {
        const created = contextCreated.safeParse(payload);
        if (created.success && contexts.size < MAX_TRACKED_CONTEXTS)
          contexts.add(created.data.context.id);
        return;
      }
      case "Runtime.executionContextDestroyed": {
        const cleared = contextDestroyed.safeParse(payload);
        if (!cleared.success) return;
        const { executionContextId } = cleared.data;
        contexts.delete(executionContextId);
        if (latest?.context === executionContextId) latest = undefined;
        for (const [id, script] of scripts)
          if (script.context === executionContextId) scripts.delete(id);
        return;
      }
      case "Runtime.executionContextsCleared":
        clear();
        return;
      case "Debugger.scriptParsed": {
        const parsed = scriptParsed.safeParse(payload);
        if (!parsed.success || scripts.size >= MAX_TRACKED_SCRIPTS) return;
        const {
          scriptId,
          url,
          embedderName,
          executionContextId,
          length,
          sourceMapURL,
        } = parsed.data;
        if (
          url !== embedderName ||
          !contexts.has(executionContextId) ||
          !isInlinePreviewMap(sourceMapURL)
        )
          return;
        const path = previewScriptPath(url, endpoint);
        if (path)
          scripts.set(scriptId, { path, context: executionContextId, length });
        return;
      }
      case "Runtime.exceptionThrown":
        latest = exceptionAt(payload);
        exception();
    }
  }

  return {
    clear,
    message,
    get current() {
      return latest;
    },
  };
}
