import { repository } from "./links.ts";
import { z } from "zod";
import { writeSchema } from "./write.ts";

const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const branch = z.string().min(1);
export const actionSchema = z.union([
  writeSchema,
  z.strictObject({
    kind: z.literal("pushToPull"),
    head: objectId,
    branch,
    number: z.int().positive(),
    headRepo: repository,
    headRef: branch,
    headSha: objectId,
  }),
  z.strictObject({
    kind: z.literal("commit"),
    head: objectId,
    tree: objectId,
    branch,
    message: z.string().refine((text) => !!text.trim()),
  }),
  z.strictObject({ kind: z.literal("push"), head: objectId, branch }),
]);
export type GitHubAction = z.infer<typeof actionSchema>;
