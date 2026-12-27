import { editor, Uri } from "monaco-editor/editor/editor.api.js";
import {
  JsxEmit,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
  type CompilerOptions,
  type IExtraLibs,
  type TypeScriptWorker,
} from "monaco-editor/languages/features/typescript/register.js";
import TypeScriptWorkerEntry from "monaco-editor/language/typescript/ts.worker.js?worker";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { SymbolConfigVersion } from "../../../src/modules/editor/symbolConfigFiles.ts";
import { analyzeConfiguredProject, untilAbort } from "./symbolProjectClient.ts";
import {
  isSymbolSource,
  parentDirectories,
  pathsWithCaseConflicts,
} from "./symbolSourcePath.ts";
import {
  PROJECT_FILE_LIMIT,
  PROJECT_UTF16_LIMIT,
} from "./symbolProjectProtocol.ts";

export { isSymbolSource } from "./symbolSourcePath.ts";

const DISPLAY_MATCH_LIMIT = 100;
const EXCERPT_UTF16_LIMIT = 320;
const WORKER_TIMEOUT_MS = 12_000;
let nextProject = 0;

export type SymbolLookup = "definition" | "references";

export type SymbolMatch = {
  path: string;
  line: number;
  column: number;
  fileVersion: string | undefined;
  excerpt: ReturnType<typeof matchExcerpt>;
  previousLine: string | undefined;
  nextLine: string | undefined;
};

export type SymbolResults = {
  directory: string | undefined;
  configPath?: string;
  configVersions: readonly SymbolConfigVersion[];
  missingSources: readonly string[];
  total: number;
  unreadable: number;
  caseConflicts: number;
  matches: SymbolMatch[];
};

type WorkerLocation = {
  fileName: string;
  textSpan: { start: number; length: number };
  failedAliasResolution?: boolean;
};

type LookupRequest = {
  lookup: SymbolLookup;
  session: string;
  path: string;
  files: readonly string[];
  text: string;
  offset: number;
  signal: AbortSignal;
};

async function loadSources(
  { session, path, text, signal }: LookupRequest,
  candidates: readonly string[],
  conflictingPaths: ReadonlySet<string>,
) {
  const read = new Map<string, string | null>();
  for (const directory of ["", ...parentDirectories(path), undefined]) {
    const paths =
      directory === undefined
        ? []
        : candidates.filter((candidate) => candidate.startsWith(directory));
    if (paths.length + 1 > PROJECT_FILE_LIMIT) continue;
    for (const cached of read.keys())
      if (!paths.includes(cached)) read.delete(cached);
    const sources: { path: string; text: string | null }[] = [{ path, text }];
    let characters = text.length;
    let caseConflicts = 0;
    for (const candidate of paths) {
      signal.throwIfAborted();
      if (conflictingPaths.has(candidate)) {
        sources.push({ path: candidate, text: null });
        caseConflicts++;
        continue;
      }
      let source = read.get(candidate);
      if (source === undefined) {
        try {
          source = await untilAbort(call("read", session, candidate), signal);
        } catch {
          signal.throwIfAborted();
          source = null;
        }
        read.set(candidate, source);
      }
      characters += source?.length ?? 0;
      if (characters > PROJECT_UTF16_LIMIT) break;
      sources.push({ path: candidate, text: source });
    }
    if (characters <= PROJECT_UTF16_LIMIT)
      return { directory, sources, caseConflicts };
  }
  throw new Error(
    tr(
      "検索範囲を決められませんでした。",
      "Could not determine where to search.",
    ),
  );
}

function contextLine(model: editor.ITextModel, line: number) {
  if (line < 1 || line > model.getLineCount()) return undefined;
  const text = model.getLineContent(line);
  return text.length > EXCERPT_UTF16_LIMIT
    ? `${text.slice(0, EXCERPT_UTF16_LIMIT)}…`
    : text;
}

function matchExcerpt(text: string, position: number, length: number) {
  const start = Math.max(
    0,
    Math.min(
      position - Math.floor(EXCERPT_UTF16_LIMIT / 3),
      text.length - EXCERPT_UTF16_LIMIT,
    ),
  );
  const end = Math.min(text.length, start + EXCERPT_UTF16_LIMIT);
  const matchEnd = Math.min(position + length, end);
  return {
    before: `${start > 0 ? "…" : ""}${text.slice(start, position)}`,
    match: text.slice(position, matchEnd),
    after: `${text.slice(matchEnd, end)}${end < text.length ? "…" : ""}`,
  };
}

async function diskTextVersion(text: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function findSymbols(
  request: LookupRequest,
): Promise<SymbolResults> {
  if (request.text.length > PROJECT_UTF16_LIMIT)
    throw new Error(
      tr(
        "編集中のファイルが大きすぎて検索できません。",
        "The current file is too large to search.",
      ),
    );
  const candidates = request.files.filter(
    (candidate) => candidate !== request.path && isSymbolSource(candidate),
  );
  const conflictingPaths = pathsWithCaseConflicts([
    request.path,
    ...candidates,
  ]);
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(WORKER_TIMEOUT_MS),
  ]);
  signal.throwIfAborted();
  const root = `/__grove-symbols-${++nextProject}`;
  const models: {
    path: string;
    model: editor.ITextModel;
    text: string | null;
  }[] = [];
  const byFile = new Map<string, (typeof models)[number]>();
  const addSource = (path: string, text: string | null) => {
    // Reserve skipped module paths so resolution cannot attribute symbols
    // from a fallback, such as a .js file, to a skipped .ts file.
    const model = editor.createModel(
      text ?? "export {};",
      "plaintext",
      Uri.from({ scheme: "grove-symbols", path: `${root}/${path}` }),
    );
    const source = { path, model, text };
    models.push(source);
    byFile.set(model.uri.path, source);
    return model;
  };
  let worker: Worker | undefined;
  let proxy: editor.MonacoWebWorker<TypeScriptWorker> | undefined;
  try {
    const { lookup, session, path, text, offset } = request;
    async function analyze(
      files: readonly string[],
      conflicts: ReadonlySet<string>,
    ) {
      if (conflicts.has(path))
        throw new Error(
          tr(
            "編集中のファイルか親フォルダーに大文字・小文字だけが異なる名前があるため、検索できません。",
            "The current file or a parent directory has a name that differs only by letter case. Cannot search this file.",
          ),
        );
      let configuredCharacters = request.text.length;
      return analyzeConfiguredProject(
        session,
        { lookup, path, files, text, offset, conflictingPaths: conflicts },
        signal,
        async (path) => {
          const cached = byFile.get(`${root}/${path}`);
          if (cached)
            return { status: "file", content: cached.model.getValue() };
          let text;
          try {
            text = await call("read", request.session, path);
          } catch {
            return { status: "unreadable" };
          }
          signal.throwIfAborted();
          if (
            models.length + 1 >= PROJECT_FILE_LIMIT ||
            configuredCharacters + text.length > PROJECT_UTF16_LIMIT
          )
            return { status: "tooLarge" };
          const normalized = addSource(path, text).getValue();
          configuredCharacters += Math.max(normalized.length, text.length);
          if (configuredCharacters > PROJECT_UTF16_LIMIT)
            return { status: "tooLarge" };
          return { status: "file", content: normalized };
        },
      );
    }
    let configured = await analyze(request.files, conflictingPaths);
    if (configured.status === "complete" && configured.missingSources.length) {
      const state = await untilAbort(
        call(
          "verifySymbolProject",
          session,
          configured.versions,
          [],
          configured.missingSources,
        ),
        signal,
      );
      if (!state.current) {
        for (const { model } of models) model.dispose();
        models.length = 0;
        byFile.clear();
        const files = [...new Set([...request.files, ...state.added])];
        configured = await analyze(
          files,
          pathsWithCaseConflicts([
            path,
            ...files.filter((file) => file !== path && isSymbolSource(file)),
          ]),
        );
      }
    }
    if (configured.status === "invalidConfig")
      throw new Error(
        tr(
          `${configured.path} を読み込めないか、設定に問題があります。`,
          `Could not use ${configured.path}. Check the configuration.`,
        ),
      );
    if (configured.status === "outsideWorktree")
      throw new Error(
        tr(
          `${configured.path} が作業ツリー外のファイルを参照しているため、移動先を表示できません。`,
          `Could not show a destination because ${configured.path} refers to a file outside the worktree.`,
        ),
      );
    if (configured.status === "tooLarge")
      throw new Error(
        tr(
          `${configured.path} の検索対象が上限を超えました。`,
          `The search scope of ${configured.path} exceeds the limit.`,
        ),
      );
    if (configured.status === "membershipUnknown")
      throw new Error(
        tr(
          `${configured.path} の検索対象が上限を超えたため、このファイルを含むか確認できませんでした。`,
          `Could not determine whether ${configured.path} includes this file because its search scope exceeds the limit.`,
        ),
      );
    if (
      configured.status === "analysisFailed" ||
      configured.status === "diagnostics"
    )
      throw new Error(
        tr(
          "コードを解析できませんでした。もう一度検索してください。",
          "Could not analyze the code. Try searching again.",
        ),
      );

    let directory: string | undefined;
    let caseConflicts = 0;
    let unreadable = 0;
    let configPath: string | undefined;
    let locations: readonly WorkerLocation[];
    if (configured.status === "complete") {
      addSource(request.path, request.text);
      configPath = configured.configPath;
      unreadable = configured.unreadable;
      caseConflicts = configured.caseConflicts;
      locations = configured.locations.map(({ fileName, textSpan }) => ({
        fileName: `${root}/${fileName}`,
        textSpan,
      }));
    } else {
      for (const { model } of models) model.dispose();
      models.length = 0;
      byFile.clear();
      const sources = await loadSources(
        { ...request, signal },
        candidates,
        conflictingPaths,
      );
      directory = sources.directory;
      caseConflicts = sources.caseConflicts;
      unreadable =
        sources.sources.filter(({ text }) => text === null).length -
        caseConflicts;
      const extraLibs: IExtraLibs = {};
      for (const { path, text } of sources.sources) {
        const model = addSource(path, text);
        // Encoded URIs would mix encoded directory names with raw module names.
        extraLibs[model.uri.path] = { content: model.getValue(), version: 1 };
      }
      worker = new TypeScriptWorkerEntry();
      // Monaco 0.58 requires compiler options before serving proxy requests.
      worker.postMessage("ignore");
      worker.postMessage({
        compilerOptions: {
          allowJs: true,
          noLib: true,
          jsx: JsxEmit.Preserve,
          target: ScriptTarget.ESNext,
          module: ModuleKind.ESNext,
          moduleResolution: ModuleResolutionKind.NodeJs,
          moduleDetection: 3,
        } satisfies CompilerOptions,
        extraLibs,
      });
      proxy = editor.createWebWorker<TypeScriptWorker>({ worker });
      const client = await untilAbort(proxy.getProxy(), signal);
      const sourceName = models[0].model.uri.path;
      const definitions: readonly WorkerLocation[] =
        (await untilAbort(
          client.getDefinitionAtPosition(sourceName, request.offset),
          signal,
        )) ?? [];
      const resolved = definitions.filter(
        (definition) =>
          !definition.failedAliasResolution &&
          typeof byFile.get(definition.fileName)?.text === "string",
      );
      locations =
        request.lookup === "references" && resolved.length > 0
          ? ((await untilAbort(
              client.getReferencesAtPosition(sourceName, request.offset),
              signal,
            )) ?? [])
          : resolved;
    }
    const coordinates = new Map<
      string,
      {
        source: (typeof models)[number];
        line: number;
        column: number;
        length: number;
      }
    >();
    for (const {
      fileName,
      textSpan: { start, length },
    } of locations) {
      const source = byFile.get(fileName);
      if (
        !source ||
        source.text === null ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(length) ||
        start < 0 ||
        length < 1 ||
        start + length > source.model.getValueLength()
      )
        continue;
      const { lineNumber: line, column } = source.model.getPositionAt(start);
      coordinates.set(JSON.stringify([source.path, line, column]), {
        source,
        line,
        column,
        length,
      });
    }
    const ordered = [...coordinates.values()].sort(
      (a, b) =>
        a.source.path.localeCompare(b.source.path) ||
        a.line - b.line ||
        a.column - b.column,
    );
    const visible = ordered.slice(0, DISPLAY_MATCH_LIMIT);
    const fileVersions = new Map<string, Promise<string>>();
    for (const {
      source: { path, text },
    } of visible) {
      if (path === request.path || text === null || fileVersions.has(path))
        continue;
      // Hash the disk text before Monaco normalizes line endings and removes a BOM.
      fileVersions.set(path, diskTextVersion(text));
    }
    const matches = await Promise.all(
      visible.map(async ({ source, line, column, length }) => {
        return {
          path: source.path,
          line,
          column,
          fileVersion: await fileVersions.get(source.path),
          excerpt: matchExcerpt(
            source.model.getLineContent(line),
            column - 1,
            length,
          ),
          previousLine: contextLine(source.model, line - 1),
          nextLine: contextLine(source.model, line + 1),
        };
      }),
    );
    return {
      directory,
      configPath,
      configVersions: configured.versions,
      missingSources:
        configured.status === "complete" ? configured.missingSources : [],
      total: ordered.length,
      unreadable,
      caseConflicts,
      matches,
    };
  } finally {
    if (proxy) proxy.dispose();
    else worker?.terminate();
    for (const { model } of models) model.dispose();
  }
}
