declare module "monaco-editor/languages/features/typescript/lib/typescriptServices.js" {
  import type {
    CompilerOptions,
    Diagnostic as ServiceDiagnostic,
  } from "monaco-editor/languages/features/typescript/register.js";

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

  export type SyntaxNode = {
    kind: number;
    pos: number;
    end: number;
    parent: SyntaxNode;
    forEachChild(visit: (node: SyntaxNode) => void): void;
    getStart(sourceFile: SyntaxNode): number;
    getChildren(sourceFile: SourceFile): readonly SyntaxNode[];
  };
  export type SourceFile = SyntaxNode & {
    parseDiagnostics: readonly unknown[];
  };
  export type ExpressionStatement = SyntaxNode & {
    expression: SyntaxNode;
  };
  export type PropertyAccessExpression = SyntaxNode & {
    name: SyntaxNode;
    expression: SyntaxNode;
  };

  export const flattenDiagnosticMessageText: (
    message: ServiceDiagnostic["messageText"],
    newLine: string,
  ) => string;

  export const typescript: {
    ScriptTarget: { Latest: number };
    SyntaxKind: {
      SourceFile: number;
      Block: number;
      ModuleBlock: number;
      CaseClause: number;
      DefaultClause: number;
      SuperKeyword: number;
      PrivateIdentifier: number;
      PropertyAccessExpression: number;
      ElementAccessExpression: number;
      CallExpression: number;
      NewExpression: number;
      TaggedTemplateExpression: number;
      NonNullExpression: number;
      ExpressionWithTypeArguments: number;
    };
    createSourceFile(
      fileName: string,
      sourceText: string,
      languageVersion: number,
      setParentNodes?: boolean,
      scriptKind?: number,
    ): SourceFile;
    forEachChild<T>(
      node: SyntaxNode,
      visit: (child: SyntaxNode) => T | undefined,
    ): T | undefined;
    isExpressionStatement(node: SyntaxNode): node is ExpressionStatement;
    isParenthesizedExpression(
      node: SyntaxNode,
    ): node is SyntaxNode & { expression: SyntaxNode };
    isPropertyAccessExpression(
      node: SyntaxNode,
    ): node is PropertyAccessExpression;
    ScriptKind: { JSX: number; TSX: number };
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
