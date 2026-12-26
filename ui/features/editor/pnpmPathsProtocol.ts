// Monaco reports the length of the buffer in UTF-16 code units before copying it.
export const MAX_PNPM_LOCKFILE_CODE_UNITS = 2 * 1024 * 1024;
export const MAX_PNPM_WORKSPACE_PROJECTS = 1_000;
export const MAX_PNPM_PATH_RESULTS = 50;
export const MAX_PNPM_PATH_RESULT_CODE_UNITS = 128 * 1024;

export type PnpmDependencyKind = "runtime" | "development" | "optional";
export type PnpmPathStep = {
  resolved: string;
  kind: PnpmDependencyKind;
  alias?: string;
  linkPath?: string;
};
export type PnpmPathsResult = {
  paths: PnpmPathStep[][];
  unresolved: number;
  limited: boolean;
  excludedLinks: boolean;
  legacyPlatformVariants: boolean;
};

export type PnpmLockfileError = "size" | "yaml" | "format" | "project-limit";
export type PnpmPathsRequest =
  | { type: "load"; text: string }
  | { type: "search"; project: string; packageName: string };
export type PnpmPathsReply =
  | { type: "projects"; projects: string[] }
  | { type: "paths"; result: PnpmPathsResult }
  | { type: "error"; error: PnpmLockfileError };
