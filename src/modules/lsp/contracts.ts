import { isAbsolute } from "node:path";
import { z } from "zod";
import { validatePath } from "../git/validation.ts";

export const LANGUAGE_SERVER_BUFFER_BYTES = 1024 * 1024;

function printable(text: string) {
  for (let index = 0; index < text.length; index++) {
    const character = text.charCodeAt(index);
    if (character < 32 || character === 127) return false;
  }
  return true;
}

const absolutePath = z
  .string()
  .max(4096)
  .refine((path) => isAbsolute(path) && printable(path));

const serverLaunch = {
  executable: absolutePath,
  args: z.array(z.string().max(4096).refine(printable)).max(32),
};

const projectRelativePath = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => {
    if (!printable(path)) return false;
    if (path === ".") return true;
    try {
      validatePath(path);
      return true;
    } catch {
      return false;
    }
  });

export const languageServerConfiguration = z
  .object({
    ...serverLaunch,
    language: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_+.-]{0,39}$/),
    suffix: z.string().regex(/^\.[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/),
    vueTypeScript: z
      .object({
        ...serverLaunch,
        pluginLocation: absolutePath,
        tsserver: absolutePath,
      })
      .strict()
      .optional(),
    angularProject: projectRelativePath.optional(),
    jdtBuild: z.literal(true).optional(),
    tailwindStylesheet: projectRelativePath
      .refine((path) => path.endsWith(".css"))
      .optional(),
  })
  .strict()
  .refine(
    ({
      angularProject,
      jdtBuild,
      language,
      suffix,
      tailwindStylesheet,
      vueTypeScript,
    }) => {
      if (jdtBuild)
        return (
          language === "java" &&
          suffix === ".java" &&
          angularProject === undefined &&
          tailwindStylesheet === undefined &&
          !vueTypeScript
        );
      if (tailwindStylesheet !== undefined)
        return (
          angularProject === undefined &&
          !vueTypeScript &&
          language === "typescriptreact" &&
          suffix === ".tsx"
        );
      if (angularProject !== undefined)
        return !vueTypeScript && language === "typescript" && suffix === ".ts";
      return !vueTypeScript || (language === "vue" && suffix === ".vue");
    },
  );

export const languageServerPosition = z.object({
  line: z.int().min(0).max(0x7fffffff),
  character: z.int().min(0).max(0x7fffffff),
});
export const languageServerFeature = z.enum([
  "definition",
  "references",
  "implementation",
  "completion",
  "hover",
]);
export const languageServerCallHierarchyQuery = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("prepare"), position: languageServerPosition })
    .strict(),
  z.object({ kind: z.enum(["incoming", "outgoing"]), id: z.uuid() }).strict(),
]);
export const languageServerSnapshot = z
  .object({
    path: z.string().min(1).max(4096),
    view: z.int().positive(),
    version: z.int().positive(),
    text: z.string().max(LANGUAGE_SERVER_BUFFER_BYTES),
  })
  .strict();

export type LanguageServerConfig = z.infer<typeof languageServerConfiguration>;
export type Position = z.infer<typeof languageServerPosition>;
export type Feature = z.infer<typeof languageServerFeature>;
export type SupportedFeature = Feature | "documentSymbol" | "callHierarchy";
export type Snapshot = z.infer<typeof languageServerSnapshot>;
export type Range = { start: Position; end: Position };
export type DocumentSymbol = {
  name: string;
  kind: number;
  range: Range;
  selectionRange?: Range;
  children: DocumentSymbol[];
};
export type Target = { path: string; range: Range; version?: string };
export type CallHierarchyQuery = z.infer<
  typeof languageServerCallHierarchyQuery
>;
export type CallHierarchyNode = {
  id: string;
  key: string;
  name: string;
  detail?: string;
  path: string;
  external?: true;
  sites: {
    target: Target;
    text: string;
    previewRange?: { start: number; end: number };
  }[];
};
export type CallHierarchyResult =
  | { kind: "stale" | "failed" | "unsupported" | "limit" }
  | { kind: "calls"; items: CallHierarchyNode[]; excluded: boolean };
export type JavaDefinition = { id: string; label: string; range?: Range };
export type JavaSourceResult =
  | { kind: "source"; text: string; range?: Range }
  | { kind: "stale" | "failed" | "limit" };
export type Diagnostic = { range: Range; severity: number; message: string };
export type Completion = {
  label: string;
  detail?: string;
  text: string;
  range?: Range;
  snippet?: boolean;
  suggestAgain?: true;
};
export type ConnectionStatus = {
  id: string;
  cwd: string;
  config: LanguageServerConfig;
} & (
  | { state: "starting" | "stopping" }
  | {
      state: "connected";
      features: SupportedFeature[];
      jdtBuild?: "loading" | "ready";
    }
  | {
      state: "failed";
      reason:
        | "changed"
        | "protocol"
        | "ended"
        | "timeout"
        | "unsupported"
        | "tailwindProjectUnavailable"
        | "tailwindResponseTooLarge"
        | "vueTypeScriptRequired"
        | "vueTypeScriptUnsupported";
    }
);
export type LanguageResult =
  | { kind: "stale" | "unsupported" | "limit" | "failed" }
  | {
      kind: "definition" | "references" | "implementation";
      targets: Target[];
      javaTargets?: JavaDefinition[];
      excluded: boolean;
      changed?: boolean;
    }
  | { kind: "completion"; items: Completion[] }
  | { kind: "hover"; text: string | undefined }
  | { kind: "documentSymbol"; symbols: DocumentSymbol[] };
