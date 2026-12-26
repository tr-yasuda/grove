import type { Api } from "../../../src/service.ts";

export type Confirmation = {
  title: string;
  details: string;
  action: Parameters<Api["githubExecute"]>[2];
  draftVersion?: string;
  onSuccess?: () => void;
};
