import { z } from "zod/v4";
import { revision, validatePath } from "../git/validation.ts";

export const LOCAL_WORK_ITEM_TITLE_LIMIT = 240;

const objectId = z.string().transform(revision);
const path = z.string().transform((value) => {
  validatePath(value);
  return value;
});
const status = z.string().regex(/^[ACDMRT]$/);
const modeChange = z.strictObject({
  before: z.string().regex(/^[0-7]{6}$/),
  after: z.string().regex(/^[0-7]{6}$/),
});
const selectionFields = {
  base: objectId,
  target: objectId,
  path,
  oldPath: path,
  status,
};
const linkRequest = z.strictObject({
  id: z.uuid(),
  selection: z.strictObject({
    ...selectionFields,
    version: z.string().min(1),
    beforeVersion: z.string().regex(/^[0-9a-f]{64}$/),
    afterVersion: z.string().regex(/^[0-9a-f]{64}$/),
  }),
});

const operationFields = { itemId: z.uuid(), operationId: z.uuid() };
export const localWorkItemOperation = z.discriminatedUnion("kind", [
  z.strictObject({
    ...operationFields,
    kind: z.literal("create"),
    title: z
      .string()
      .trim()
      .min(1)
      .max(LOCAL_WORK_ITEM_TITLE_LIMIT)
      .refine((value) => !value.includes("\0")),
    link: linkRequest.optional(),
  }),
  z.strictObject({
    ...operationFields,
    kind: z.literal("link"),
    link: linkRequest,
  }),
  z.strictObject({
    ...operationFields,
    kind: z.literal("status"),
    done: z.boolean(),
    statusVersion: z.int().nonnegative(),
  }),
]);
export type LocalWorkItemOperation = z.infer<typeof localWorkItemOperation>;
export type LocalWorkItemSelection = z.infer<typeof linkRequest>["selection"];

export const localWorkItemLinkRow = z.object({
  ...selectionFields,
  sourceBase: objectId,
  id: z.uuid(),
  modeChange: modeChange.optional(),
});
export type LocalWorkItemLink = z.infer<typeof localWorkItemLinkRow>;
export const localWorkItemRow = z.object({
  id: z.uuid(),
  title: z.string(),
  done: z.union([z.literal(0), z.literal(1)]).transform(Boolean),
  statusVersion: z.int().nonnegative(),
});
export type LocalWorkItem = z.infer<typeof localWorkItemRow> & {
  links: LocalWorkItemLink[];
};
