import { decodeJobResult, type JobResult } from "../build/jobResult.ts";
import { z } from "zod";
export const activitySchema = z
  .object({
    seq: z.number().int(),
    sid: z.string(),
    kind: z.string(),
    text: z.string(),
    time: z.number().int(),
  })
  .transform((entry): typeof entry & { jobResult?: JobResult } =>
    entry.kind === "jobResult"
      ? { ...entry, jobResult: decodeJobResult(entry.text) }
      : entry,
  );
export const checkpointSchema = z.object({
  rev: z.string(),
  label: z.string(),
  time: z.number().int(),
});
export type Entry = z.infer<typeof activitySchema>;
export type Point = z.infer<typeof checkpointSchema>;
