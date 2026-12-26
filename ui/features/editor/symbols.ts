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
  fileVersion: string | undefined;
  excerpt: ReturnType<typeof matchExcerpt>;
  previousLine: string | undefined;
  nextLine: string | undefined;
};

export type SymbolResults = {
  directory: string | undefined;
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

function parentDirectories(path: string) {
  const directories: string[] = [];
  for (
    let slash = path.indexOf("/");
    slash !== -1;
    slash = path.indexOf("/", slash + 1)
  )
    directories.push(path.slice(0, slash + 1));
  return directories;
}

function pathsWithCaseConflicts(paths: string[]) {
  const byCanonicalPath = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const path of paths) {
    // TypeScript also keys its module-resolution cache by containing directory.
    // Match its file-name casing, which preserves dotted I, dotless i, and sharp s.
    for (const entry of [...parentDirectories(path), path]) {
      const canonical = entry.replace(
        /[^\u0130\u0131\u00dfa-z0-9\\/:\-_. ]+/g,
        (part) => part.toLowerCase(),
      );
      const previousPath = byCanonicalPath.get(canonical);
      if (previousPath === undefined) byCanonicalPath.set(canonical, entry);
      else if (previousPath !== entry) {
        conflicts.add(previousPath);
        conflicts.add(entry);
      }
    }
  }
  return new Set(
    paths.filter(
      (path) =>
        conflicts.has(path) ||
        parentDirectories(path).some((directory) => conflicts.has(directory)),
    ),
  );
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
  const conflictingPaths = pathsWithCaseConflicts([path, ...candidates]);
  if (conflictingPaths.has(path))
    throw new Error(
      tr(
        "編集中のファイルか親フォルダーに大文字・小文字だけが異なる名前があるため、検索できません。",
        "The current file or a parent directory has a name that differs only by letter case. Cannot search this file.",
      ),
    );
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
  const { directory, sources, caseConflicts } = await loadSources(request);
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
  let worker: Worker | undefined;
  let proxy: editor.MonacoWebWorker<TypeScriptWorker> | undefined;
  try {
    const extraLibs: IExtraLibs = {};
    for (const { path, text } of sources) {
      // Reserve skipped module paths so resolution cannot attribute symbols
      // from a fallback, such as a .js file, to a skipped .ts file.
      const model = editor.createModel(
        text ?? "export {};",
        "plaintext",
        Uri.from({ scheme: "grove-symbols", path: `${root}/${path}` }),
      );
      const source = { path, model, text };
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
    const resolved = definitions.filter((definition) => {
      const source = byFile.get(definition.fileName);
      return (
        !definition.failedAliasResolution && source && source.text !== null
      );
    });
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
      total: ordered.length,
      unreadable:
        sources.filter(({ text }) => text === null).length - caseConflicts,
      caseConflicts,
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
