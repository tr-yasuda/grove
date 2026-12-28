declare module "monaco-editor/languages/features/typescript/lib/typescriptServices.js" {
  import type {
    CompilerOptions,
    Diagnostic as ServiceDiagnostic,
  } from "monaco-editor/languages/features/typescript/register.js";

  export interface CompilerNode {
    parent?: CompilerNode;
    getStart(source?: CompilerSource): number;
    getSourceFile(): CompilerSource;
  }
  export interface CompilerSource extends CompilerNode {
    fileName: string;
  }
  export interface CompilerSymbol {
    flags: number;
    declarations?: readonly CompilerNode[];
  }
  export type CompilerType = {
    flags: number;
    value?: string;
    isUnion(): this is CompilerType & { types: readonly CompilerType[] };
  };
  type TypeChecker = {
    getTypeAtLocation(node: CompilerNode): CompilerType;
    getPropertyOfType(
      type: CompilerType,
      name: string,
    ): CompilerSymbol | undefined;
    getSymbolAtLocation(node: CompilerNode): CompilerSymbol | undefined;
    getShorthandAssignmentValueSymbol(
      node: CompilerNode,
    ): CompilerSymbol | undefined;
    getAliasedSymbol(symbol: CompilerSymbol): CompilerSymbol;
    getExportSpecifierLocalTargetSymbol(
      node: CompilerNode,
    ): CompilerSymbol | undefined;
  };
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

  export const flattenDiagnosticMessageText: (
    message: ServiceDiagnostic["messageText"],
    newLine: string,
  ) => string;

  export const typescript: {
    isIdentifier(node: CompilerNode): node is CompilerNode & { text: string };
    isStringLiteralLike(
      node: CompilerNode,
    ): node is CompilerNode & { text: string };
    isShorthandPropertyAssignment(
      node: CompilerNode,
    ): node is CompilerNode & { name: CompilerNode };
    isExportSpecifier(
      node: CompilerNode,
    ): node is CompilerNode & { propertyName?: CompilerNode };
    forEachChild(
      node: CompilerNode,
      visit: (child: CompilerNode) => void,
    ): void;
    isElementAccessExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
      argumentExpression: CompilerNode;
    };
    SymbolFlags: { Alias: number };
    TypeFlags: { Any: number; StringLike: number; StringLiteral: number };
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
        | {
            getSourceFile(path: string): CompilerSource | undefined;
            getTypeChecker(): TypeChecker;
          }
        | undefined;
      getSyntacticDiagnostics(path: string): readonly ServiceDiagnostic[];
      getSemanticDiagnostics(path: string): readonly ServiceDiagnostic[];
      getSuggestionDiagnostics(path: string): readonly ServiceDiagnostic[];
      getRenameInfo(
        path: string,
        offset: number,
        preferences: { allowRenameOfImportPath: boolean },
      ):
        | { canRename: false }
        | { canRename: true; displayName: string; kind: string };
      findRenameLocations(
        path: string,
        offset: number,
        findInStrings: boolean,
        findInComments: boolean,
        preferences: { providePrefixAndSuffixTextForRename: boolean },
      ):
        | readonly (SymbolLocation & {
            prefixText?: string;
            suffixText?: string;
          })[]
        | undefined;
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

declare module "monaco-editor/languages/features/typescript/lib/lib.js" {
  export const libFileMap: Record<string, string | undefined>;
}
