import { z } from "zod";
import { validatePath } from "../git/validation.ts";

const composePath = z
  .string()
  .max(4096)
  .regex(/\.ya?ml$/i)
  .refine((path) => {
    try {
      validatePath(path);
      return [...path].every(
        (character) => character >= " " && character !== "\u007f",
      );
    } catch {
      return false;
    }
  });

export const composeConfigSelection = z.strictObject({
  files: z
    .array(composePath)
    .min(1)
    .max(8)
    .refine((paths) => new Set(paths).size === paths.length),
  profiles: z
    .array(
      z
        .string()
        .max(255)
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/),
    )
    .max(16),
});

export type ComposeConfigSelection = z.infer<typeof composeConfigSelection>;
