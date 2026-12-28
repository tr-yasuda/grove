declare module "monaco-editor/languages/features/typescript/lib/typescriptServices.js" {
  import type {
    CompilerOptions,
    Diagnostic as ServiceDiagnostic,
  } from "monaco-editor/languages/features/typescript/register.js";

  type DirectoryEntries = { files: string[]; directories: string[] };
  type Diagnostic = { code: number };
  type ScriptSnapshot = {
    getText(start: number, end: number): string;
    getLength(): number;
  };
  type SymbolLocation = {
    fileName: string;
    textSpan: { start: number; length: number };
    failedAliasResolution?: boolean;
  };

  type SyntaxNode = {
    kind: number;
    end: number;
    getStart(source?: SyntaxNode): number;
    getChildren(source?: SyntaxNode): readonly SyntaxNode[];
  };
  type JsxAttribute = SyntaxNode & { name: SyntaxNode };
  type JsxOpeningTag = SyntaxNode & {
    tagName: SyntaxNode;
    attributes: SyntaxNode & { pos: number; properties: readonly SyntaxNode[] };
  };
  type CompletionEntry = {
    name: string;
    kind: string;
    sortText: string;
    source?: string;
    replacementSpan?: { start: number; length: number };
  };
  type DisplayPart = { text: string };

  export const flattenDiagnosticMessageText: (
    message: ServiceDiagnostic["messageText"],
    newLine: string,
  ) => string;

  export const typescript: {
    SyntaxKind: { SlashToken: number; GreaterThanToken: number };
    ScriptTarget: { Latest: number };
    createSourceFile(path: string, text: string, target: number): SyntaxNode;
    forEachChild<T>(
      node: SyntaxNode,
      visit: (child: SyntaxNode) => T | undefined,
    ): T | undefined;
    isJsxOpeningElement(node: SyntaxNode): node is JsxOpeningTag;
    isJsxSelfClosingElement(node: SyntaxNode): node is JsxOpeningTag;
    isJsxAttribute(node: SyntaxNode): node is JsxAttribute;
    isPropertyAccessExpression(
      node: SyntaxNode,
    ): node is SyntaxNode & { name: SyntaxNode };
    getDefaultLibFileName(options: CompilerOptions): string;
    parseConfigFileTextToJson(
      path: string,
      content: string,
    ): { config: unknown; error?: Diagnostic };
    getDirectoryPath(path: string): string;
    resolveProjectReferencePath(reference: { path: string }): string;
    getNormalizedAbsolutePath(path: string, directory: string): string;
    getParsedCommandLineOfConfigFile(
      path: string,
      options: CompilerOptions,
      host: {
        getCurrentDirectory(): string;
        useCaseSensitiveFileNames: boolean;
        readFile(path: string): string | undefined;
        fileExists(path: string): boolean;
        readDirectory(
          path: string,
          extensions: string[],
          excludes?: string[],
          includes?: string[],
          depth?: number,
        ): string[];
        onUnRecoverableConfigFileDiagnostic(diagnostic: Diagnostic): void;
      },
    ):
      | {
          fileNames: string[];
          options: CompilerOptions;
          errors: Diagnostic[];
          projectReferences?: { path: string }[];
        }
      | undefined;
    matchFiles(
      path: string,
      extensions: string[],
      excludes: string[] | undefined,
      includes: string[] | undefined,
      caseSensitive: boolean,
      currentDirectory: string,
      depth: number | undefined,
      entries: (path: string) => DirectoryEntries,
      realpath: (path: string) => string,
    ): string[];
    ScriptSnapshot: { fromString(text: string): ScriptSnapshot };
    createLanguageService(host: {
      getCompilationSettings(): CompilerOptions;
      getCurrentDirectory(): string;
      getDefaultLibFileName(): string;
      getScriptFileNames(): string[];
      getProjectVersion(): string;
      getScriptVersion(path: string): string;
      getScriptSnapshot(path: string): ScriptSnapshot | undefined;
      fileExists(path: string): boolean;
      readFile(path: string): string | undefined;
      useCaseSensitiveFileNames(): boolean;
    }): {
      getProgram():
        | { getSourceFile(path: string): SyntaxNode | undefined }
        | undefined;
      getSyntacticDiagnostics(path: string): readonly ServiceDiagnostic[];
      getSemanticDiagnostics(path: string): readonly ServiceDiagnostic[];
      getSuggestionDiagnostics(path: string): readonly ServiceDiagnostic[];
      getDefinitionAtPosition(
        path: string,
        offset: number,
      ): readonly SymbolLocation[] | undefined;
      getReferencesAtPosition(
        path: string,
        offset: number,
      ): readonly SymbolLocation[] | undefined;
      getCompletionsAtPosition(
        path: string,
        offset: number,
        options: Record<string, never>,
      ):
        | {
            entries: readonly CompletionEntry[];
            isMemberCompletion: boolean;
            optionalReplacementSpan?: { start: number; length: number };
          }
        | undefined;
      getCompletionEntryDetails(
        path: string,
        offset: number,
        name: string,
        formatOptions: undefined,
        source: string | undefined,
        preferences: Record<string, never>,
      ):
        | {
            displayParts: readonly DisplayPart[];
            documentation: readonly DisplayPart[];
          }
        | undefined;
      dispose(): void;
    };
  };
}

declare module "monaco-editor/languages/features/typescript/lib/lib.js" {
  export const libFileMap: Record<string, string | undefined>;
}
