import { randomUUID } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fileTextVersion, type WorktreeLocation } from "../editor/location.ts";
import { read } from "../git/files.ts";
import {
  type NodeBreakpoint,
  type NodeDebugMove,
  type NodeDebugPause,
  type NodeExceptionPauseMode,
  type NodeFrameValuesUnavailable,
  type NodeRunFailure,
  type NodeVariable,
} from "./contract.ts";
import { InspectorConnection } from "./inspectorConnection.ts";
import { createNodeReaderExpression } from "./readerInNode.ts";
import { inspectorLineSeparators } from "./source.ts";
import { PausedNodeValues, readerObjectId } from "./values.ts";

const MAX_FRAMES = 24;
const MAX_SCOPES = 6;
const MAX_VARIABLES = 60;
const MAX_VALUE_UNITS = 280;
const MAX_TRACKED_FILES = 4_096;

const locationSchema = z.object({
  scriptId: z.string(),
  lineNumber: z.int().nonnegative(),
  columnNumber: z.int().nonnegative().default(0),
});
const frameSchema = z.object({
  functionName: z.string(),
  location: locationSchema,
  scopeChain: z.array(
    z.object({
      type: z.string(),
      object: z.object({ objectId: z.string().optional() }),
    }),
  ),
});
const pauseSchema = z.object({
  callFrames: z.array(frameSchema),
  reason: z.string(),
  data: z.unknown().optional(),
});
const combinedPauseReasons = z.object({
  reasons: z.array(z.object({ reason: z.string() })),
});
const sourceSchema = z.object({ scriptSource: z.string() });
const scriptSchema = z.object({
  url: z.string(),
  scriptId: z.string(),
  hasSourceURL: z.boolean().optional(),
  embedderName: z.string().optional(),
  endLine: z.int().nonnegative(),
  executionContextId: z.int().positive().optional(),
});
type Frame = z.infer<typeof frameSchema>;
type Paused = { id: string; frames: Frame[]; values?: PausedNodeValues };
type Script = { path: string; label: string; executionContextId?: number };
export type NodeDebugSettings = {
  session: string;
  cwd: string;
  path: string;
  version: string;
  breakpoints: number[];
  pauseOnExceptions: NodeExceptionPauseMode;
  failed: (kind: NodeRunFailure) => void;
  paused: (pause: NodeDebugPause, breakpoints: NodeBreakpoint[]) => void;
  resumed: () => void;
};

const commands: Record<NodeDebugMove, string> = {
  resume: "Debugger.resume",
  stepOver: "Debugger.stepOver",
  stepInto: "Debugger.stepInto",
  stepOut: "Debugger.stepOut",
};

function localPath(cwd: string, url: string): string {
  const target = new URL(url);
  if (target.search || target.hash) return "";
  const local = relative(cwd, fileURLToPath(target));
  return local &&
    !isAbsolute(local) &&
    local !== ".." &&
    !local.startsWith(".." + sep)
    ? local
    : "";
}

function loadedBomColumns(loaded: string, version: string) {
  // Monaco removes the first BOM. Node's ES module loader can already have
  // removed it before V8 sees the source.
  if (fileTextVersion(loaded) === version)
    return loaded.startsWith("\uFEFF") ? 1 : 0;
  if (fileTextVersion("\uFEFF" + loaded) === version) return 0;
}

export class NodeDebugger {
  private readonly settings: NodeDebugSettings;
  private readonly connection: InspectorConnection;
  private readonly scripts = new Map<string, Script>();
  private current?: Paused;
  private defaultContext?: number;
  private valueReaderFactory?: string;
  private entryScript?: { scriptId: string; endLine: number };
  private awaitingEntryPause = true;
  private bindings: NodeBreakpoint[] = [];
  private closed = false;

  constructor(endpoint: string, settings: NodeDebugSettings) {
    this.settings = settings;
    this.connection = new InspectorConnection(
      endpoint,
      (method, params) => this.receive(method, params),
      () => this.fail("inspector"),
    );
    void this.initialize().catch(() => this.fail("inspector"));
  }

  private async initialize() {
    const { connection } = this;
    await connection.opened;
    await connection.request("Runtime.enable");
    this.valueReaderFactory = await connection
      .request("Runtime.evaluate", {
        expression: createNodeReaderExpression,
        silent: true,
      })
      .then(readerObjectId)
      .catch(() => undefined);
    await connection.request("Debugger.enable");
    const { pauseOnExceptions } = this.settings;
    // V8 suppresses exceptions from blackboxed scripts if the stack has no visible frame.
    if (pauseOnExceptions === "none")
      await connection.request("Debugger.setBlackboxPatterns", {
        patterns: ["^node:"],
      });
    try {
      await connection.request("Debugger.setPauseOnExceptions", {
        state: pauseOnExceptions,
      });
    } catch {
      this.fail("exceptionSettings");
      return;
    }
    await connection.request("Runtime.runIfWaitingForDebugger");
  }

  private fail(kind: NodeRunFailure) {
    if (!this.closed) this.settings.failed(kind);
  }

  private receive(method: string, params: unknown) {
    if (method === "Runtime.executionContextCreated") {
      const parsed = z
        .object({
          context: z.object({
            id: z.int().positive(),
            auxData: z.object({ isDefault: z.boolean() }).optional(),
          }),
        })
        .safeParse(params);
      if (
        parsed.success &&
        parsed.data.context.auxData?.isDefault &&
        this.defaultContext === undefined
      )
        this.defaultContext = parsed.data.context.id;
    } else if (method === "Runtime.executionContextDestroyed") {
      const parsed = z
        .object({ executionContextId: z.int().positive() })
        .safeParse(params);
      // Node waits for the Inspector connection to close before completing exit.
      if (
        parsed.success &&
        parsed.data.executionContextId === this.defaultContext
      )
        this.close();
    } else if (method === "Debugger.scriptParsed") {
      const parsed = scriptSchema.safeParse(params);
      if (parsed.success) this.rememberScript(parsed.data);
    } else if (method === "Debugger.paused") {
      const parsed = pauseSchema.safeParse(params);
      if (!parsed.success) {
        this.fail("inspector");
        return;
      }
      const { reason, callFrames, data } = parsed.data;
      let reasons = [reason];
      if (reason === "ambiguous") {
        const combined = combinedPauseReasons.safeParse(data);
        if (!combined.success) {
          this.fail("inspector");
          return;
        }
        reasons = combined.data.reasons.map(({ reason }) => reason);
      }
      void this.handlePause(callFrames.slice(0, MAX_FRAMES), reasons).catch(
        () => this.fail("inspector"),
      );
    } else if (method === "Debugger.resumed") {
      this.clearPause();
      this.settings.resumed();
    }
  }

  private rememberScript({
    url,
    scriptId,
    hasSourceURL,
    embedderName,
    endLine,
    executionContextId,
  }: z.infer<typeof scriptSchema>) {
    let path = "";
    const original = hasSourceURL ? embedderName : url;
    if (original?.startsWith("file:")) {
      try {
        path = localPath(this.settings.cwd, original);
      } catch {
        // An invalid URL can still name a stack frame, but cannot open a file.
      }
    }
    if (path === this.settings.path) this.entryScript = { scriptId, endLine };
    if (this.scripts.size >= MAX_TRACKED_FILES) {
      const oldest = this.scripts.keys().next().value;
      if (oldest) this.scripts.delete(oldest);
    }
    this.scripts.set(scriptId, {
      path,
      label: (path || url).slice(0, MAX_VALUE_UNITS),
      executionContextId,
    });
  }

  private async source(scriptId: string) {
    const result = await this.connection.request("Debugger.getScriptSource", {
      scriptId,
    });
    return sourceSchema.parse(result).scriptSource;
  }

  private async bindEntryBreakpoints() {
    const { cwd, path, version, breakpoints } = this.settings;
    const entry = this.entryScript;
    const currentVersion = await read(cwd, path).then(
      fileTextVersion,
      () => undefined,
    );
    if (!entry) {
      this.fail("inspector");
      return false;
    }
    if (
      currentVersion !== version ||
      loadedBomColumns(await this.source(entry.scriptId), version) === undefined
    ) {
      this.fail("sourceChanged");
      return false;
    }
    const { scriptId, endLine } = entry;
    for (const line of breakpoints) {
      if (line - 1 > endLine) {
        this.bindings.push({ line, bound: false });
        continue;
      }
      const result = await this.connection.request(
        "Debugger.getPossibleBreakpoints",
        {
          start: { scriptId, lineNumber: line - 1, columnNumber: 0 },
          end: { scriptId, lineNumber: line, columnNumber: 0 },
        },
      );
      const { locations } = z
        .object({ locations: z.array(locationSchema) })
        .parse(result);
      const location = locations.find(
        ({ scriptId: id, lineNumber }) =>
          id === scriptId && lineNumber === line - 1,
      );
      if (!location) {
        this.bindings.push({ line, bound: false });
        continue;
      }
      const breakpoint = await this.connection.request(
        "Debugger.setBreakpoint",
        { location },
      );
      const { breakpointId, actualLocation } = z
        .object({
          breakpointId: z.string(),
          actualLocation: locationSchema,
        })
        .parse(breakpoint);
      const bound =
        actualLocation.scriptId === scriptId &&
        actualLocation.lineNumber === line - 1;
      if (!bound)
        await this.connection.request("Debugger.removeBreakpoint", {
          breakpointId,
        });
      this.bindings.push({ line, bound });
    }
    return true;
  }

  private async handlePause(frames: Frame[], reasons: readonly string[]) {
    this.clearPause();
    const id = randomUUID();
    const pause: Paused = {
      id,
      frames,
      values: this.valueReaderFactory
        ? new PausedNodeValues(this.connection, this.valueReaderFactory, id)
        : undefined,
    };
    this.current = pause;
    // Loader exceptions and subsequent steps can pause before Node's --inspect-brk stop.
    if (this.awaitingEntryPause && reasons.includes("Break on start")) {
      this.awaitingEntryPause = false;
      if (!(await this.bindEntryBreakpoints())) return;
    }
    const sources = new Map<
      string,
      Promise<{ version: string; bomColumns: number } | undefined>
    >();
    const visibleFrames = await Promise.all(
      frames.map(async ({ functionName, location }) => {
        const { scriptId, lineNumber, columnNumber } = location;
        const script = this.scripts.get(scriptId);
        let mark: WorktreeLocation | undefined;
        if (script?.path) {
          let inspection = sources.get(scriptId);
          if (!inspection) {
            inspection = this.locateSource(script.path, scriptId);
            sources.set(scriptId, inspection);
          }
          const matched = await inspection;
          if (matched)
            mark = {
              session: this.settings.session,
              path: script.path,
              line: lineNumber + 1,
              column: Math.max(
                1,
                columnNumber + 1 - (lineNumber === 0 ? matched.bomColumns : 0),
              ),
              version: matched.version,
            };
        }
        return {
          functionName: functionName.slice(0, MAX_VALUE_UNITS),
          label: script?.label ?? "",
          line: lineNumber + 1,
          location: mark,
          valuesUnavailable: this.valuesUnavailable(script),
        };
      }),
    );
    if (!this.closed && this.current === pause) {
      const reason = reasons.find(
        (reason) => reason === "exception" || reason === "promiseRejection",
      );
      this.settings.paused(
        { id: pause.id, reason, frames: visibleFrames },
        this.bindings,
      );
    }
  }

  private async locateSource(path: string, scriptId: string) {
    const { cwd, version, path: entry } = this.settings;
    const recorded = await read(cwd, path).then(
      fileTextVersion,
      () => undefined,
    );
    if (!recorded || (path === entry && recorded !== version)) return;
    const loaded = await this.source(scriptId);
    if (inspectorLineSeparators.test(loaded)) return;
    const bomColumns = loadedBomColumns(loaded, recorded);
    if (bomColumns !== undefined) return { version: recorded, bomColumns };
  }

  private valuesUnavailable(
    script?: Script,
  ): NodeFrameValuesUnavailable | undefined {
    if (!this.valueReaderFactory) return "readerUnavailable";
    // CDP rejects transferring object handles between JavaScript worlds.
    if (
      script?.executionContextId !== undefined &&
      this.defaultContext !== undefined &&
      script.executionContextId !== this.defaultContext
    )
      return "otherContext";
  }

  async move(pauseId: string, action: NodeDebugMove) {
    if (this.current?.id !== pauseId) return false;
    await this.connection.request(commands[action]);
    return true;
  }

  async inspect(
    pauseId: string,
    index: number,
  ): Promise<NodeVariable[] | undefined> {
    const pause = this.current;
    if (pause?.id !== pauseId) return;
    const frame = pause.frames[index];
    const values = pause.values;
    if (!frame || !values) return;
    const selection = values.selectFrame(index);
    if (this.valuesUnavailable(this.scripts.get(frame.location.scriptId)))
      return;
    const variables: NodeVariable[] = [];
    let scopeCount = 0;
    for (const {
      type,
      object: { objectId },
    } of frame.scopeChain) {
      if (type === "global" || type === "with" || !objectId) continue;
      const result = await values.scope(
        selection,
        objectId,
        MAX_VARIABLES - variables.length,
      );
      if (!result || this.current !== pause) return;
      if (result.unavailable === "readFailed")
        throw Error("スコープ内の変数を取得できませんでした。");
      variables.push(
        ...result.properties.map((property) => ({ ...property, scope: type })),
      );
      scopeCount++;
      if (variables.length >= MAX_VARIABLES || scopeCount >= MAX_SCOPES) break;
    }
    return variables;
  }

  expand(pauseId: string, index: number, handle: string) {
    const pause = this.current;
    if (pause?.id === pauseId && pause.frames[index])
      return pause.values?.expand(index, handle);
  }

  private clearPause() {
    this.current?.values?.dispose();
    this.current = undefined;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearPause();
    this.connection.close();
  }
}
