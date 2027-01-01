export const MAX_XML_EDIT_SOURCE_CHARS = 262_144;
export const MAX_XML_EDIT_VALUE_CHARS = 4_096;

export type XmlAttributeEdit = {
  operation: "change" | "add" | "remove";
  name: string;
  value: string;
  siblings: boolean;
};

export type XmlChildEdit = {
  operation: "child";
  name: string;
  value: string;
  siblings: boolean;
  skipExisting: boolean;
};

export type XmlWrapEdit = {
  operation: "wrap";
  name: string;
  siblings: boolean;
  contents: boolean;
};

export type XmlUnwrapEdit = {
  operation: "unwrap";
  scope: "single" | "siblings" | "file";
};

export type XmlEditRequest = {
  source: string;
  cursor: number;
  inspectUnwrap?: boolean;
  edit?: XmlAttributeEdit | XmlChildEdit | XmlWrapEdit | XmlUnwrapEdit;
};

export type XmlEditTarget = {
  kind: "target";
  element: string;
  attributes: { name: string; value: string }[];
  hasSiblings: boolean;
  isRoot?: boolean;
  unwrap?: { siblings: number; file: number; rootExcluded: boolean };
};

export type TextEdit = { from: number; to: number; text: string };
export type XmlEditPreview = {
  kind: "preview";
  replacement: string;
  edits: TextEdit[];
  skippedExisting?: number;
  wrappedCount?: number;
  unwrap?: {
    count: number;
    attributes: number;
    empty: number;
    rootExcluded: boolean;
  };
};

export type XmlEditFailure =
  | "syntax"
  | "version"
  | "doctype"
  | "cursor"
  | "sourceLimit"
  | "valueLimit"
  | "editLimit"
  | "name"
  | "output"
  | "childName"
  | "wrapName"
  | "wrapNamespace"
  | "unwrapRoot"
  | "unwrapContext"
  | "emptyContents"
  | "childExists"
  | "noChange";

export type XmlEditResult =
  | XmlEditTarget
  | XmlEditPreview
  | { kind: "unwrapContext"; line: number }
  | { kind: Exclude<XmlEditFailure, "unwrapContext"> };
