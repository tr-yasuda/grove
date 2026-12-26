import { z } from "zod";
import { validatePath } from "../git/validation.ts";

const MAX_PATH_CHARS = 512;
export const jobPathSchema = z
  .string()
  .min(1)
  .max(MAX_PATH_CHARS)
  .refine((path) => {
    if (/[\\:\p{Cc}]/u.test(path)) return false;
    try {
      validatePath(path);
      return true;
    } catch {
      return false;
    }
  });
export const jobLocationSchema = z.object({
  path: jobPathSchema,
  line: z.int().positive(),
});
export type JobLocation = z.infer<typeof jobLocationSchema>;

export function locationInCheckout(cwd: string, file: string, line: unknown) {
  if (!file.startsWith(cwd + "/")) return;
  return jobLocationSchema.safeParse({ path: file.slice(cwd.length + 1), line })
    .data;
}
