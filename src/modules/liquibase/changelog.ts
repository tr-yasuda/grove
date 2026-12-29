export type ChangelogEntry = {
  name: string;
  line: number;
  attributes: ReadonlyMap<string, string>;
  signature: string;
  sqlFiles: SqlReference[];
  unsupported?: true;
};

export type SqlReference = {
  line: number;
  attributes: ReadonlyMap<string, string>;
};

export type Changelog = {
  attributes: ReadonlyMap<string, string>;
  entries: ChangelogEntry[];
};

export const changelogAttributes = new Set([
  "logicalFilePath",
  "context",
  "contextFilter",
  "objectQuotingStrategy",
]);

export function normalizeAttributes(attributes: ReadonlyMap<string, string>) {
  return [...attributes].sort(([left], [right]) => (left < right ? -1 : 1));
}

const opaqueChanges = new Set([
  "customChange",
  "customPrecondition",
  "loadData",
  "loadUpdateData",
]);
const externalFields = new Set([
  "path",
  "valueClobFile",
  "valueBlobFile",
  "changeSetId",
]);

export function hasExternalChangeInput(name: string) {
  return opaqueChanges.has(name) || externalFields.has(name);
}
