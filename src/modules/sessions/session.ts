import { z } from "zod";
import { phases } from "./lifecycle.ts";
export const sessionSchema = z.object({
  id: z.string(),
  name: z.string(),
  repo: z.string(),
  cwd: z.string(),
  base: z.string(),
  state: z.enum(phases),
  thread: z.string().nullish(),
  archived: z.number().int().min(0).max(1),
});
export type Session = z.infer<typeof sessionSchema>;
