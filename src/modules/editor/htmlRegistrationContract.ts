import type { WorktreeLocation } from "./location.ts";

export const MAX_HTML_REGISTRATION_SOURCE_BYTES = 512 * 1024;
export const MAX_HTML_REGISTRATION_MATCHES = 100;

export type HtmlRegistrationKind = "customElement" | "angularJsController";

export type HtmlRegistrationQuery = {
  path: string;
  version: string;
  source: string;
  cursor: number;
};

type Matches<Name extends string> = {
  kind: "matches";
  locations: WorktreeLocation[];
  incomplete: boolean;
} & Record<Name, string>;

export type HtmlRegistrationSearch<Name extends string> =
  | Matches<Name>
  | { kind: "missing" | "sourceTooLarge" };

export type AngularJsControllerSearch = HtmlRegistrationSearch<"controller">;
export type CustomElementSearch =
  | Matches<"tag">
  | { kind: "noTag" | "sourceTooLarge" };
