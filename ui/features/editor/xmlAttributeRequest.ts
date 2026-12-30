export const MAX_XML_EDIT_SOURCE_CHARS = 262_144;
export const MAX_XML_ATTRIBUTE_VALUE_CHARS = 4_096;

export type XmlAttributeEdit = {
  operation: "change" | "add" | "remove";
  name: string;
  value: string;
  siblings: boolean;
};

export type XmlAttributeRequest = {
  source: string;
  cursor: number;
  edit?: XmlAttributeEdit;
};

export type XmlAttributeTarget = {
  kind: "target";
  element: string;
  attributes: { name: string; value: string }[];
  hasSiblings: boolean;
};

export type TextEdit = { from: number; to: number; text: string };
export type XmlAttributePreview = {
  kind: "preview";
  replacement: string;
  edits: TextEdit[];
};

export type XmlAttributeFailure =
  | "syntax"
  | "version"
  | "doctype"
  | "cursor"
  | "sourceLimit"
  | "valueLimit"
  | "editLimit"
  | "name"
  | "output"
  | "noChange";

export type XmlAttributeResult =
  | XmlAttributeTarget
  | XmlAttributePreview
  | { kind: XmlAttributeFailure };
