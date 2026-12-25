import { z } from "zod";
export const activitySchema = z.object({
  seq: z.number().int(),
  sid: z.string(),
  kind: z.string(),
  text: z.string(),
  time: z.number().int(),
});
export const checkpointSchema = z.object({
  rev: z.string(),
  label: z.string(),
  time: z.number().int(),
});
export type Entry = z.infer<typeof activitySchema>;
export type Point = z.infer<typeof checkpointSchema>;
