import type { WorktreeLocation } from "./location.ts";

export const MAX_CUSTOM_ELEMENT_SOURCE_BYTES = 512 * 1024;
export const MAX_CUSTOM_ELEMENT_MATCHES = 100;

export type CustomElementQuery = {
  path: string;
  version: string;
  source: string;
  cursor: number;
};

export type CustomElementSearch =
  | { kind: "noTag" | "sourceTooLarge" }
  | {
      kind: "matches";
      tag: string;
      locations: WorktreeLocation[];
      incomplete: boolean;
    };
