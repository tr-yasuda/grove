import {
  editor,
  MarkerSeverity,
  MarkerTag,
} from "monaco-editor/editor/editor.api.js";
import {
  getJavaScriptWorker,
  getTypeScriptWorker,
  javascriptDefaults,
  typescriptDefaults,
  type Diagnostic,
} from "monaco-editor/languages/features/typescript/register.js";
import { call } from "../../shared/bridge.ts";
import {
  createSymbolProjectRunner,
  untilAbort,
} from "./symbolProjectClient.ts";
import {
  PROJECT_DIAGNOSTIC_LIMIT,
  PROJECT_FILE_LIMIT,
  PROJECT_UTF16_LIMIT,
  type ProjectDiagnostic,
  type SymbolProjectResult,
} from "./symbolProjectProtocol.ts";
import { isSymbolSource, pathsWithCaseConflicts } from "./symbolSourcePath.ts";

const DIAGNOSTIC_OWNER = "grove-typescript";
const DIAGNOSTIC_DEBOUNCE_MS = 250;
const DIAGNOSTIC_TIMEOUT_MS = 12_000;
const CONFIG_RECHECK_MS = 1500;
const INVALID_CONFIG_RETRY_MS = 5_000;

// Monaco's DiagnosticMessageChain shape is shared with the language worker.
function diagnosticText(
  message: Diagnostic["messageText"],
  indent = "",
): string {
  if (typeof message === "string") return indent + message;
  return [
    indent + message.messageText,
    ...(message.next ?? []).map((next) => diagnosticText(next, indent + "  ")),
  ].join("\n");
}

async function nativeDiagnostics(
  model: editor.ITextModel,
  signal: AbortSignal,
) {
  const javascript = model.getLanguageId() === "javascript";
  const defaults = javascript ? javascriptDefaults : typescriptDefaults;
  const getWorker = await untilAbort(
    javascript ? getJavaScriptWorker() : getTypeScriptWorker(),
    signal,
  );
  const worker = await untilAbort(getWorker(model.uri), signal);
  const file = model.uri.toString();
  const options = defaults.getDiagnosticsOptions();
  const parts: Promise<readonly Diagnostic[]>[] = [];
  if (!options.noSyntaxValidation)
    parts.push(worker.getSyntacticDiagnostics(file));
  if (!options.noSemanticValidation)
    parts.push(worker.getSemanticDiagnostics(file));
  if (!options.noSuggestionDiagnostics)
    parts.push(worker.getSuggestionDiagnostics(file));
  const received = await untilAbort(Promise.all(parts), signal);
  return received
    .flat()
    .filter(({ code }) => !options.diagnosticCodesToIgnore?.includes(code))
    .slice(0, PROJECT_DIAGNOSTIC_LIMIT)
    .map((diagnostic) => ({
      message: diagnosticText(diagnostic.messageText),
      code: diagnostic.code,
      category: diagnostic.category,
      start: diagnostic.start,
      length: diagnostic.length,
      unnecessary: Boolean(diagnostic.reportsUnnecessary),
      deprecated: Boolean(diagnostic.reportsDeprecated),
    }));
}

function markerData(model: editor.ITextModel, diagnostic: ProjectDiagnostic) {
  const start = model.getPositionAt(diagnostic.start ?? 0);
  const end = model.getPositionAt(
    (diagnostic.start ?? 0) + (diagnostic.length || 1),
  );
  const severities = [
    MarkerSeverity.Warning,
    MarkerSeverity.Error,
    MarkerSeverity.Hint,
    MarkerSeverity.Info,
  ];
  const tags: MarkerTag[] = [];
  if (diagnostic.unnecessary) tags.push(MarkerTag.Unnecessary);
  if (diagnostic.deprecated) tags.push(MarkerTag.Deprecated);
  return {
    severity: severities[diagnostic.category],
    message: diagnostic.message,
    code: String(diagnostic.code),
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
    tags,
  };
}

export function monitorTypeScriptDiagnostics(
  model: editor.ITextModel,
  session: string,
  path: string,
  files: readonly string[] | undefined,
) {
  let projectFiles = files;
  const findConflicts = (paths: readonly string[] | undefined) =>
    pathsWithCaseConflicts(
      paths ? [...new Set([path, ...paths.filter(isSymbolSource)])] : [path],
    );
  let conflictingPaths = findConflicts(projectFiles);
  const runner = createSymbolProjectRunner();
  const lifetime = new AbortController();
  let project: SymbolProjectResult | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking = false;
  let edited = false;
  let analyzedProjectVersion: number | undefined;
  const canPublish = (version: number) =>
    !lifetime.signal.aborted &&
    !model.isDisposed() &&
    model.getVersionId() === version;

  async function verify(result: SymbolProjectResult) {
    if (!result.versions) return false;
    const verified = await call(
      "verifySymbolProject",
      session,
      result.versions,
      "sources" in result ? (result.sources ?? []) : [],
      "missingSources" in result ? (result.missingSources ?? []) : [],
    ).catch(() => undefined);
    if (!verified || lifetime.signal.aborted) return false;
    if (projectFiles && (verified.added.length || verified.removed.length)) {
      const updated = new Set(projectFiles);
      for (const file of verified.removed) updated.delete(file);
      for (const file of verified.added) updated.add(file);
      projectFiles = [...updated];
      conflictingPaths = findConflicts(projectFiles);
    }
    return verified.current;
  }

  function schedule(clearMarkers = true) {
    clearTimeout(timer);
    if (clearMarkers) editor.setModelMarkers(model, DIAGNOSTIC_OWNER, []);
    timer = setTimeout(() => {
      timer = undefined;
      if (checking) edited = true;
      else void validate();
    }, DIAGNOSTIC_DEBOUNCE_MS);
  }

  async function recheck(result: SymbolProjectResult) {
    const unchanged = await verify(result);
    if (
      lifetime.signal.aborted ||
      checking ||
      project !== result ||
      timer !== undefined
    )
      return;
    if (!unchanged) {
      project = undefined;
      runner.reset();
      schedule();
    } else {
      timer = setTimeout(() => {
        timer = undefined;
        void recheck(result);
      }, CONFIG_RECHECK_MS);
    }
  }

  async function validate() {
    if (lifetime.signal.aborted) return;
    checking = true;
    const version = model.getVersionId();
    try {
      if (project && !(await verify(project))) {
        runner.reset();
        project = undefined;
      }
      if (lifetime.signal.aborted) return;

      const text = model.getValue();
      const analyzedVersion = model.getVersionId();
      const eligible =
        text.length <= PROJECT_UTF16_LIMIT && !conflictingPaths.has(path);
      if ((!projectFiles || !eligible) && project?.status === "diagnostics") {
        runner.reset();
        project = undefined;
      }
      if (
        projectFiles &&
        eligible &&
        (!project ||
          project.status === "diagnostics" ||
          (project.status !== "unconfigured" &&
            analyzedProjectVersion !== analyzedVersion))
      ) {
        const files = projectFiles;
        const analyze = () => {
          let sourceReads = 1;
          let characters = text.length;
          return runner.analyze(
            session,
            { lookup: "diagnostics", path, files, text, conflictingPaths },
            AbortSignal.any([
              lifetime.signal,
              AbortSignal.timeout(DIAGNOSTIC_TIMEOUT_MS),
            ]),
            async (sourcePath) => {
              if (++sourceReads > PROJECT_FILE_LIMIT)
                return { status: "tooLarge" };
              const source = await call(
                "readSymbolSource",
                session,
                sourcePath,
              );
              if (source.status !== "file") return source;
              characters += source.content.length;
              return characters > PROJECT_UTF16_LIMIT
                ? { status: "tooLarge", version: source.version }
                : source;
            },
          );
        };
        try {
          const reused = project?.status === "diagnostics";
          analyzedProjectVersion = analyzedVersion;
          project = await analyze();
          if (
            reused &&
            project.status === "tooLarge" &&
            canPublish(analyzedVersion)
          )
            project = await analyze();
        } catch {
          project = { status: "analysisFailed" };
        }
      }
      if (!canPublish(analyzedVersion)) return;
      const diagnostics =
        project?.status === "diagnostics"
          ? project.diagnostics
          : await nativeDiagnostics(
              model,
              AbortSignal.any([
                lifetime.signal,
                AbortSignal.timeout(DIAGNOSTIC_TIMEOUT_MS),
              ]),
            );
      if (project?.versions && !(await verify(project))) {
        runner.reset();
        project = undefined;
        if (canPublish(analyzedVersion) && timer === undefined) schedule();
        return;
      }
      if (!canPublish(analyzedVersion)) return;
      editor.setModelMarkers(
        model,
        DIAGNOSTIC_OWNER,
        diagnostics.map((issue) => markerData(model, issue)),
      );
      if (timer === undefined && !edited) {
        const result = project;
        if (
          result?.versions &&
          !(
            result.status === "analysisFailed" && result.sources === undefined
          ) &&
          !(result.status === "tooLarge" && result.sources === undefined)
        ) {
          timer = setTimeout(() => {
            timer = undefined;
            void recheck(result);
          }, CONFIG_RECHECK_MS);
        } else if (result) {
          timer = setTimeout(() => schedule(false), INVALID_CONFIG_RETRY_MS);
        }
      }
    } catch {
      if (canPublish(version) && timer === undefined)
        timer = setTimeout(schedule, CONFIG_RECHECK_MS);
    } finally {
      checking = false;
      if (edited && !lifetime.signal.aborted) {
        edited = false;
        if (timer === undefined) void validate();
      }
    }
  }

  const changes = model.onDidChangeContent(() => schedule());
  schedule();
  return () => {
    lifetime.abort();
    clearTimeout(timer);
    changes.dispose();
    runner.reset();
    if (!model.isDisposed())
      editor.setModelMarkers(model, DIAGNOSTIC_OWNER, []);
  };
}
