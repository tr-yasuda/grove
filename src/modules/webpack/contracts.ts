export const WEBPACK_SOURCE_MAX_BYTES = 1024 * 1024;

export type WebpackImportRequest = {
  source: string;
  offset: number;
  sourceVersion: string;
};

export type WebpackAliasResult =
  | { status: "selection" | "unconfigured" | "unmatched" }
  | {
      status:
        | "configuration"
        | "ambiguous"
        | "unresolved"
        | "scope"
        | "changed"
        | "limit"
        | "timeout"
        | "unreadable";
    }
  | {
      status: "found";
      specifier: string;
      configPath: string;
      configVersion: string;
      sourceVersion: string;
      path: string;
      version: string;
    };

export type WebpackAliasLocation = {
  requestId: string;
  specifier: string;
  configPath: string;
  configVersion: string;
};
