import { z } from "zod";
export const commentSchema = z.object({
  path: z.string(),
  oldPath: z.string(),
  base: z.string(),
  target: z.string(),
  side: z.enum(["old", "new"]),
  start: z.number().int(),
  end: z.number().int(),
  code: z.string(),
  text: z.string(),
});
export type Comment = z.infer<typeof commentSchema>;
export const noteSchema = commentSchema.extend({
  id: z.string(),
  sid: z.string(),
  sent: z.number().int(),
  delivery: z.enum(["draft", "sending", "uncertain", "sent"]),
  retryToken: z.string(),
});
export type Note = z.infer<typeof noteSchema>;
