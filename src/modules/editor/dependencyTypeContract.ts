export const DEPENDENCY_SOURCE_MAX_BYTES = 1024 * 1024;

export type DependencyTypeRequest = { source: string; offset: number };

export type DependencyTypeError =
  | "selection"
  | "busy"
  | "packageBoundary"
  | "scope"
  | "unreadable"
  | "hardlink"
  | "timeout"
  | "changed"
  | "limit"
  | "configuration"
  | "unresolved"
  | "local"
  | "noDeclaration";

export type DependencyTypeResult =
  | { status: DependencyTypeError }
  | {
      status: "found";
      specifier: string;
      compilerVersion: string;
      configPath?: string;
      mode?: "import" | "require";
      declarationPath: string;
      provider?: { name: string; version: string };
      content: string;
    };
