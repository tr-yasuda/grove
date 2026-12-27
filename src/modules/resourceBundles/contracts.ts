export type BundleRequest = {
  path: string;
  root?: string;
  locale?: string;
  review?: { base: string; target: string; oldPath?: string };
};

export type PropertyDefinition = {
  line: number;
  value: string;
  sourceText: string;
};

export type BundleFile = {
  path: string;
  encoding: "utf-8" | "iso-8859-1";
  version: string;
  revision?: string;
  editorCompatible: boolean;
};

export type BundleValue = {
  file: BundleFile;
  definitions: PropertyDefinition[];
  value: string;
};

export type BundleRow = {
  key: string;
  base?: BundleValue;
  explicit?: BundleValue;
  effective?: BundleValue;
  priorBase?: BundleValue;
  translationUnchanged?: boolean;
  otherDuplicates: BundleValue[];
};

export type BundleChoices = {
  root: string;
  roots: string[];
  locale?: string;
  locales: string[];
};

export type BundleReport = BundleChoices & {
  rootPresent: boolean;
  localePresent: boolean;
  rows: BundleRow[];
};

export type BundleIssue = {
  choices?: BundleChoices;
  issue: "invalid" | "unreadable" | "changed" | "limit";
  path: string;
  line?: number;
};
