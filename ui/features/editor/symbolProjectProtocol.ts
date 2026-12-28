import type { SymbolRenameRequest } from "../../../src/modules/workspace/symbolRenamePlan.ts";
import type { SymbolSourceVersion } from "../../../src/modules/editor/symbolSourceFiles.ts";
import type { SymbolConfigVersion } from "../../../src/modules/editor/symbolConfigFiles.ts";

export const PROJECT_FILE_LIMIT = 256;
export const PROJECT_UTF16_LIMIT = 2 * 1024 * 1024;
export const CONFIG_PROBE_LIMIT = 64;
export const PROJECT_DIAGNOSTIC_LIMIT = 100;

export type SymbolRead = {
  kind: "config" | "source" | "package";
  path: string;
};

export type SymbolReadReply =
  | { status: "missing" }
  | { status: "unreadable" | "tooLarge"; version?: string }
  | { status: "file"; content: string; version?: string };

export type ReadSymbolFile = (request: SymbolRead) => Promise<SymbolReadReply>;

export type SymbolConfigVersions = Map<string, string | null>;

export type SymbolProjectRequest = {
  path: string;
  files: readonly string[];
  conflictingPaths: ReadonlySet<string>;
  text: string;
} & (
  | { lookup: "definition" | "references"; offset: number }
  | { lookup: "diagnostics" }
  | { lookup: "jsxAttributes"; offset: number }
  | {
      lookup: "rename";
      offset: number;
      name: string;
      sourceVersion: string;
      configPaths: readonly string[];
    }
);

export type ProjectDiagnostic = {
  message: string;
  code: number;
  category: 0 | 1 | 2 | 3;
  start?: number;
  length?: number;
  unnecessary?: boolean;
  deprecated?: boolean;
};

export type JsxAttributeCompletion = {
  name: string;
  detail: string;
  documentation: string;
  sortText: string;
  replacementSpan?: { start: number; length: number };
};

export type SymbolLocation = {
  fileName: string;
  textSpan: { start: number; length: number };
};

export type SymbolProjectResult =
  | { status: "unconfigured"; versions: SymbolConfigVersion[] }
  | {
      status: "complete";
      configPath: string;
      versions: SymbolConfigVersion[];
      locations: readonly SymbolLocation[];
      missingSources: readonly string[];
      unreadable: number;
      caseConflicts: number;
    }
  | {
      status: "diagnostics";
      versions: SymbolConfigVersion[];
      sources: SymbolSourceVersion[];
      missingSources: readonly string[];
      diagnostics: ProjectDiagnostic[];
    }
  | {
      status: "jsxAttributes";
      versions: SymbolConfigVersion[];
      sources: SymbolSourceVersion[];
      missingSources: readonly string[];
      completions: JsxAttributeCompletion[];
    }
  | {
      status: "rename";
      configPath: string;
      files: SymbolRenameRequest["files"];
      versions: SymbolConfigVersion[];
      sources: SymbolSourceVersion[];
    }
  | ((
      | { status: "invalidConfig"; path: string }
      | { status: "outsideWorktree"; path: string }
      | { status: "tooLarge"; path: string }
      | { status: "membershipUnknown"; path: string }
      | {
          status:
            | "analysisFailed"
            | "renameUnavailable"
            | "renameInvalidName"
            | "renameConflict"
            | "renameProperty"
            | "renameOutsideProject";
        }
    ) & {
      versions?: SymbolConfigVersion[];
      sources?: SymbolSourceVersion[];
      missingSources?: readonly string[];
    });

export type SymbolWorkerJob = { port: MessagePort } & (
  | { request: SymbolProjectRequest }
  | { text: string }
);

export type SymbolWorkerMessage =
  | SymbolRead
  | { kind: "result"; result: SymbolProjectResult };
