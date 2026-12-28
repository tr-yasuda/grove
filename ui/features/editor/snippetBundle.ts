import { z } from "zod";
import {
  MAX_SNIPPETS,
  snippetsSchema,
  type Snippet,
} from "./snippetStorage.ts";
import {
  MAX_SNIPPET_BODY_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
} from "./snippetText.ts";

const FORMAT = "grove-snippets";
const VERSION = 1;

// JSON can use six code units for each escaped unit of a snippet body.
// The extra space covers each record and the pretty-printed envelope.
const MAX_BUNDLE_CODE_UNITS =
  MAX_SNIPPETS * (6 * MAX_SNIPPET_BODY_LENGTH + MAX_SNIPPET_NAME_LENGTH + 80) +
  128;

const bundleHeader = z.object({
  format: z.literal(FORMAT),
  version: z.number().int().positive(),
});
const bundleSchema = bundleHeader
  .extend({ snippets: snippetsSchema.min(1) })
  .strict();

type BundleResult =
  | { snippets: Snippet[]; issue?: undefined }
  | { issue: "invalid" | "version" | "tooLarge" };

export function serializeSnippetBundle(snippets: readonly Snippet[]) {
  return JSON.stringify(
    {
      format: FORMAT,
      version: VERSION,
      snippets: snippets.map(({ name, body }) => ({ name, body })),
    },
    null,
    2,
  );
}

export function parseSnippetBundle(text: string): BundleResult {
  if (text.length > MAX_BUNDLE_CODE_UNITS) return { issue: "tooLarge" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { issue: "invalid" };
  }
  const header = bundleHeader.safeParse(parsed);
  if (!header.success) return { issue: "invalid" };
  if (header.data.version !== VERSION) return { issue: "version" };
  const result = bundleSchema.safeParse(parsed);
  return result.success
    ? { snippets: result.data.snippets }
    : { issue: "invalid" };
}
