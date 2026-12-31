declare module "monaco-editor/languages/features/typescript/lib/typescriptServices.js" {
  import type {
    CompilerOptions,
    Diagnostic as ServiceDiagnostic,
  } from "monaco-editor/languages/features/typescript/register.js";

  type ResolutionMode = 1 | 99;
  export interface CompilerNode {
    kind: number;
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
    symbol?: CompilerSymbol;
    isUnion(): this is CompilerType & { types: readonly CompilerType[] };
    isIntersection(): this is CompilerType & { types: readonly CompilerType[] };
  };
  export type TypeChecker = {
    getAwaitedType(type: CompilerType): CompilerType | undefined;
    getBaseConstraintOfType(type: CompilerType): CompilerType | undefined;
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
  type ResolutionHost = {
    fileExists(path: string): boolean;
    readFile(path: string): string | undefined;
    directoryExists(path: string): boolean;
    realpath(path: string): string;
    getCurrentDirectory(): string;
    getGlobalTypingsCacheLocation(): string;
    useCaseSensitiveFileNames: boolean;
  };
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
    getEnd(): number;
    forEachChild(visit: (node: SyntaxNode) => void): void;
    getStart(sourceFile: SyntaxNode): number;
    getChildren(sourceFile: SyntaxNode): readonly SyntaxNode[];
  };
  type ImportLiteral = SyntaxNode & { parent: SyntaxNode; text: string };
  export type SourceFile = SyntaxNode & {
    impliedNodeFormat?: ResolutionMode;
    parseDiagnostics: readonly unknown[];
  };
  export type ExpressionStatement = SyntaxNode & {
    expression: SyntaxNode;
  };
  export type PropertyAccessExpression = SyntaxNode & {
    name: SyntaxNode;
    expression: SyntaxNode;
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
    hasAction?: boolean;
    replacementSpan?: { start: number; length: number };
  };
  type DisplayPart = { text: string };

  export const flattenDiagnosticMessageText: (
    message: ServiceDiagnostic["messageText"],
    newLine: string,
  ) => string;

  export const typescript: {
    isJsxOpeningElement(node: SyntaxNode): node is JsxOpeningTag;
    isJsxSelfClosingElement(node: SyntaxNode): node is JsxOpeningTag;
    isJsxAttribute(node: SyntaxNode): node is JsxAttribute;
    version: string;
    isIdentifier(node: SyntaxNode): node is SyntaxNode & { text: string };
    isImportClause(
      node: CompilerNode,
    ): node is CompilerNode & { isTypeOnly: boolean };
    isImportDeclaration(
      node: CompilerNode,
    ): node is CompilerNode & { moduleSpecifier: CompilerNode };
    isNamespaceImport(node: CompilerNode): boolean;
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
    isPropertyAccessExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
      name: CompilerNode & { text: string };
    };
    isBinaryExpression(node: CompilerNode): node is CompilerNode & {
      left: CompilerNode;
      right: CompilerNode;
      operatorToken: CompilerNode;
    };
    isComputedPropertyName(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isObjectBindingPattern(node: CompilerNode): node is CompilerNode & {
      elements: readonly {
        name: CompilerNode;
        propertyName?: CompilerNode;
        dotDotDotToken?: CompilerNode;
      }[];
    };
    isArrayLiteralExpression(node: CompilerNode): boolean;
    isObjectLiteralExpression(node: CompilerNode): node is CompilerNode & {
      properties: readonly CompilerNode[];
    };
    isMethodDeclaration(
      node: CompilerNode,
    ): node is CompilerNode & { name: CompilerNode };
    isGetAccessorDeclaration(
      node: CompilerNode,
    ): node is CompilerNode & { name: CompilerNode };
    isSetAccessorDeclaration(
      node: CompilerNode,
    ): node is CompilerNode & { name: CompilerNode };
    isPropertyAssignment(node: CompilerNode): node is CompilerNode & {
      name: CompilerNode;
    };
    isVariableDeclaration(node: CompilerNode): node is CompilerNode & {
      name: CompilerNode;
      initializer?: CompilerNode;
    };
    isArrowFunction(node: CompilerNode): node is CompilerNode & {
      parameters: readonly { name: CompilerNode }[];
    };
    isAsExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isAwaitExpression(node: CompilerNode): boolean;
    isCallExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
      arguments: readonly CompilerNode[];
    };
    isSpreadElement(node: CompilerNode): boolean;
    isWithStatement(node: CompilerNode): boolean;
    isDeclarationName(node: CompilerNode): boolean;
    isDoStatement(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isExpressionStatement(node: CompilerNode): boolean;
    isIfStatement(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isSatisfiesExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isTypeAssertionExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isWhileStatement(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isNonNullExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isTypeOfExpression(node: CompilerNode): boolean;
    isVoidExpression(node: CompilerNode): boolean;
    isWriteAccess(node: CompilerNode): boolean;
    isDeleteExpression(node: CompilerNode): boolean;
    isSpreadAssignment(node: CompilerNode): boolean;
    isParenthesizedExpression(node: CompilerNode): node is CompilerNode & {
      expression: CompilerNode;
    };
    isExpressionNode(node: CompilerNode): boolean;
    isInExpressionContext(node: CompilerNode): boolean;
    getCombinedModifierFlags(node: CompilerNode): number;
    ModifierFlags: { Ambient: number };
    SymbolFlags: { Alias: number; Module: number };
    TypeFlags: {
      Any: number;
      StringLike: number;
      StringLiteral: number;
      TypeParameter: number;
    };
    ScriptTarget: { Latest: number };
    SyntaxKind: {
      SlashToken: number;
      GreaterThanToken: number;
      InKeyword: number;
      EqualsToken: number;
      EqualsEqualsEqualsToken: number;
      ExclamationEqualsEqualsToken: number;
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
    ModuleKind: { CommonJS: 1; ESNext: 99; NodeNext: number };
    ScriptKind: { JSX: number; TSX: number };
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
    isJsxFragment(
      node: SyntaxNode,
    ): node is SyntaxNode & { openingFragment: SyntaxNode };
    isJsxNamespacedName(
      node: SyntaxNode,
    ): node is SyntaxNode & { namespace: SyntaxNode; name: SyntaxNode };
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
            getSourceFile(
              path: string,
            ): (CompilerSource & SourceFile) | undefined;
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
      ): readonly (SymbolLocation & { isWriteAccess: boolean })[] | undefined;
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
