import { z } from "zod";
import { phases } from "./lifecycle.ts";
export const providerSchema = z.enum(["codex", "claude"]);
export type Provider = z.infer<typeof providerSchema>;
export const sessionSchema = z.object({
  id: z.string(),
  name: z.string(),
  repo: z.string(),
  cwd: z.string(),
  base: z.string(),
  state: z.enum(phases),
  provider: providerSchema.optional(),
  thread: z.string().nullish(),
  archived: z.number().int().min(0).max(1),
});
export type Session = z.infer<typeof sessionSchema>;
