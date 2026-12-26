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

// Each file crosses the existing, ownership-checked read boundary. Keep the
// number of reads and the size of the text mirrored into the worker bounded.
const PROJECT_FILE_LIMIT = 256;
const PROJECT_UTF16_LIMIT = 2 * 1024 * 1024;
const DISPLAY_MATCH_LIMIT = 100;
const EXCERPT_UTF16_LIMIT = 320;
const WORKER_TIMEOUT_MS = 12_000;
let nextProject = 0;

export function isSymbolSource(path: string) {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);
}

export type SymbolLookup = "definition" | "references";

export type SymbolMatch = {
  path: string;
  line: number;
  column: number;
  text: string;
  before: string | undefined;
  after: string | undefined;
  highlightStart: number;
  highlightLength: number;
};

export type SymbolResults = {
  directory: string | undefined;
  total: number;
  unreadable: number;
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

function* candidateDirectories(path: string): Iterable<string | undefined> {
  yield "";
  for (
    let slash = path.indexOf("/");
    slash !== -1;
    slash = path.indexOf("/", slash + 1)
  )
    yield path.slice(0, slash + 1);
  yield undefined;
}

async function loadSources({
  session,
  path,
  files,
  text,
  signal,
}: LookupRequest) {
  if (text.length > PROJECT_UTF16_LIMIT)
    throw new Error(
      tr(
        "編集中のファイルが大きすぎて検索できません。",
        "The current file is too large to search.",
      ),
    );
  const candidates = files.filter(
    (candidate) => candidate !== path && isSymbolSource(candidate),
  );
  const read = new Map<string, string | null>();
  for (const directory of candidateDirectories(path)) {
    const paths =
      directory === undefined
        ? []
        : candidates.filter((candidate) => candidate.startsWith(directory));
    if (paths.length + 1 > PROJECT_FILE_LIMIT) continue;
    for (const cached of read.keys())
      if (!paths.includes(cached)) read.delete(cached);
    const sources: { path: string; text: string | null }[] = [{ path, text }];
    let characters = text.length;
    for (const candidate of paths) {
      signal.throwIfAborted();
      let source = read.get(candidate);
      if (source === undefined) {
        try {
          source = await call("read", session, candidate);
        } catch {
          source = null;
        }
        read.set(candidate, source);
      }
      characters += source?.length ?? 0;
      if (characters > PROJECT_UTF16_LIMIT) break;
      sources.push({ path: candidate, text: source });
    }
    if (characters <= PROJECT_UTF16_LIMIT) return { directory, sources };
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
  const before = Math.max(
    0,
    Math.min(
      position - Math.floor(EXCERPT_UTF16_LIMIT / 3),
      text.length - EXCERPT_UTF16_LIMIT,
    ),
  );
  const after = Math.min(text.length, before + EXCERPT_UTF16_LIMIT);
  const leading = before > 0 ? "…" : "";
  return {
    text: `${leading}${text.slice(before, after)}${after < text.length ? "…" : ""}`,
    highlightStart: position - before + leading.length,
    highlightLength: Math.min(length, after - position),
  };
}

function untilAbort<T>(operation: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export async function findSymbols(
  request: LookupRequest,
): Promise<SymbolResults> {
  const { directory, sources } = await loadSources(request);
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(WORKER_TIMEOUT_MS),
  ]);
  signal.throwIfAborted();
  const root = `/__grove-symbols-${++nextProject}`;
  const models: {
    path: string;
    model: editor.ITextModel;
    readable: boolean;
  }[] = [];
  const byFile = new Map<string, (typeof models)[number]>();
  let worker: Worker | undefined;
  let proxy: editor.MonacoWebWorker<TypeScriptWorker> | undefined;
  try {
    const extraLibs: IExtraLibs = {};
    for (const { path, text } of sources) {
      // Keep an unreadable module's path present. Resolving a different file
      // as a fallback could attribute its symbols to the unreadable module.
      const model = editor.createModel(
        text ?? "export {};",
        "plaintext",
        Uri.file(`${root}/${path}`),
      );
      const source = { path, model, readable: text !== null };
      models.push(source);
      // TypeScript appends a relative import to its source directory as text.
      // Encoded URIs would mix encoded directory names with raw module names.
      const fileName = model.uri.path;
      byFile.set(fileName, source);
      extraLibs[fileName] = { content: model.getValue(), version: 1 };
    }
    worker = new TypeScriptWorkerEntry();
    // Monaco 0.58's bundled TypeScript worker receives an initialization signal
    // and compiler settings before serving requests on the public worker proxy.
    worker.postMessage("ignore");
    worker.postMessage({
      compilerOptions: {
        allowJs: true,
        noLib: true,
        jsx: JsxEmit.Preserve,
        target: ScriptTarget.ESNext,
        module: ModuleKind.ESNext,
        moduleResolution: ModuleResolutionKind.NodeJs,
        // Isolate script globals from same-named declarations in other packages.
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
        byFile.get(definition.fileName)?.readable,
    );
    const locations: readonly WorkerLocation[] =
      request.lookup === "references" && resolved.length > 0
        ? ((await untilAbort(
            client.getReferencesAtPosition(sourceName, request.offset),
            signal,
          )) ?? [])
        : resolved;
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
        !source?.readable ||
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
    const matches = ordered
      .slice(0, DISPLAY_MATCH_LIMIT)
      .map(({ source, line, column, length }) => ({
        path: source.path,
        line,
        column,
        ...matchExcerpt(source.model.getLineContent(line), column - 1, length),
        before: contextLine(source.model, line - 1),
        after: contextLine(source.model, line + 1),
      }));
    return {
      directory,
      total: ordered.length,
      unreadable: sources.filter(({ text }) => text === null).length,
      matches,
    };
  } catch {
    signal.throwIfAborted();
    throw new Error(
      tr(
        "コードを解析できませんでした。もう一度検索してください。",
        "Could not analyze the code. Try searching again.",
      ),
    );
  } finally {
    if (proxy) proxy.dispose();
    else worker?.terminate();
    for (const { model } of models) model.dispose();
  }
}
