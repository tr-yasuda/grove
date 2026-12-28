declare module "monaco-editor/languages/features/typescript/lib/typescriptServices.js" {
  import type {
    CompilerOptions,
    Diagnostic as ServiceDiagnostic,
  } from "monaco-editor/languages/features/typescript/register.js";

  type ResolutionMode = 1 | 99;
  type SyntaxNode = {
    end: number;
    forEachChild(visit: (node: SyntaxNode) => void): void;
    kind: number;
    parent?: SyntaxNode;
    getStart(file?: SourceFile): number;
    getEnd(): number;
  };
  type ImportLiteral = SyntaxNode & { parent: SyntaxNode; text: string };
  type SourceFile = SyntaxNode & { impliedNodeFormat?: ResolutionMode };
  type ResolutionHost = {
    fileExists(path: string): boolean;
    readFile(path: string): string | undefined;
    directoryExists(path: string): boolean;
    realpath(path: string): string;
    getCurrentDirectory(): string;
    getGlobalTypingsCacheLocation(): string;
    useCaseSensitiveFileNames: boolean;
  };
  type DirectoryEntries = { files: string[]; directories: string[] };
  type JsxTag = { tagName: SyntaxNode };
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

  export const flattenDiagnosticMessageText: (
    message: ServiceDiagnostic["messageText"],
    newLine: string,
  ) => string;

  export const typescript: {
    version: string;
    ScriptTarget: { Latest: number };
    ModuleKind: { CommonJS: 1; ESNext: 99; NodeNext: number };
    ScriptKind: { JSX: number; TSX: number };
    createSourceFile(
      path: string,
      text: string,
      target: number,
      setParentNodes: boolean,
      scriptKind?: number,
    ): SourceFile;
    getTokenAtPosition(file: SourceFile, position: number): SyntaxNode;
    isStringLiteralLike(node: SyntaxNode): node is ImportLiteral;
    isImportDeclaration(
      node: SyntaxNode,
    ): node is SyntaxNode & { moduleSpecifier: SyntaxNode };
    isExportDeclaration(
      node: SyntaxNode,
    ): node is SyntaxNode & { moduleSpecifier?: SyntaxNode };
    isExternalModuleReference(
      node: SyntaxNode,
    ): node is SyntaxNode & { expression: SyntaxNode };
    isJSDocImportTag(
      node: SyntaxNode,
    ): node is SyntaxNode & { moduleSpecifier: SyntaxNode };
    isLiteralTypeNode(
      node: SyntaxNode,
    ): node is SyntaxNode & { parent: SyntaxNode; literal: SyntaxNode };
    isImportTypeNode(
      node: SyntaxNode,
    ): node is SyntaxNode & { argument: SyntaxNode };
    isImportCall(
      node: SyntaxNode,
    ): node is SyntaxNode & { arguments: SyntaxNode[] };
    isRequireCall(
      node: SyntaxNode,
      requireStringLiteralLikeArgument: boolean,
    ): node is SyntaxNode & { arguments: SyntaxNode[] };
    getImpliedNodeFormatForFile(
      path: string,
      cache: undefined,
      host: ResolutionHost,
      options: CompilerOptions,
    ): ResolutionMode | undefined;
    getModeForUsageLocation(
      file: SourceFile,
      usage: ImportLiteral,
      options: CompilerOptions,
    ): ResolutionMode | undefined;
    resolveModuleName(
      specifier: string,
      path: string,
      options: CompilerOptions,
      host: ResolutionHost,
      cache: undefined,
      reference: undefined,
      mode: ResolutionMode | undefined,
    ): {
      resolvedModule?: {
        resolvedFileName: string;
        originalPath?: string;
        isExternalLibraryImport?: boolean;
        packageId?: { name: string; version: string; subModuleName: string };
      };
      affectingLocations?: string[];
    };
    getSupportedExtensions(
      options: CompilerOptions,
    ): readonly (readonly string[])[];
    isJsxElement(
      node: SyntaxNode,
    ): node is SyntaxNode & { openingElement: JsxTag };
    isJsxSelfClosingElement(node: SyntaxNode): node is SyntaxNode & JsxTag;
    isJsxFragment(
      node: SyntaxNode,
    ): node is SyntaxNode & { openingFragment: SyntaxNode };
    isJsxAttribute(node: SyntaxNode): node is SyntaxNode & { name: SyntaxNode };
    isJsxNamespacedName(
      node: SyntaxNode,
    ): node is SyntaxNode & { namespace: SyntaxNode; name: SyntaxNode };
    isPropertyAccessExpression(
      node: SyntaxNode,
    ): node is SyntaxNode & { expression: SyntaxNode; name: SyntaxNode };
    isIdentifier(node: SyntaxNode): node is SyntaxNode & { text: string };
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
      getProgram(): { getSourceFile(path: string): unknown } | undefined;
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
      dispose(): void;
    };
  };
}

declare module "monaco-editor/language/typescript/ts.worker.js" {
  type TypeScriptWorker = {
    getScriptText(path: string): Promise<string | undefined>;
  };
  export const create: (context: unknown, options: unknown) => TypeScriptWorker;
  export const initialize: (factory: typeof create) => void;
}

declare module "monaco-editor/languages/features/typescript/lib/lib.js" {
  export const libFileMap: Record<string, string | undefined>;
}
