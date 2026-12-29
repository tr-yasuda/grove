import { z } from "zod";
import { modulePathSchema } from "../build/moduleTarget.ts";

const javaIdentifier = /^(?:[$_]|\p{ID_Start})(?:[$_]|\p{ID_Continue})*$/u;
const methodName = z.string().max(255).regex(javaIdentifier);
const qualifiedClass = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (name) =>
      !name.includes("$") &&
      name.split(".").every((part) => javaIdentifier.test(part)),
  );
const version = z.string().regex(/^[a-f0-9]{64}$/);

export const gradleDebugQuery = z.strictObject({
  report: modulePathSchema.max(4096),
  reportVersion: version,
  className: qualifiedClass,
  method: methodName,
  line: z
    .int()
    .positive()
    .max(8 * 1024 * 1024),
});

export type GradleDebugQuery = z.infer<typeof gradleDebugQuery>;

export type GradleDebugPreview = {
  execution: string;
  directory: string;
  executable: string;
  task: string;
  className: string;
  method: string;
  report: string;
};
