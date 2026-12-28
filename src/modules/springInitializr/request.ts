import { z } from "zod";

// Leave room for many combinations without sending unbounded GET query strings.
export const MAX_SPRING_DEPENDENCIES = 128;

export const springProjectRequest = z.strictObject({
  parentId: z.uuid(),
  artifactId: z
    .string()
    .max(96)
    .regex(/^[a-z0-9][a-z0-9_.-]*[a-z0-9]$|^[a-z0-9]$/i),
  groupId: z
    .string()
    .max(128)
    .regex(/^[a-z0-9_][a-z0-9_-]*(?:\.[a-z0-9_][a-z0-9_-]*)*$/i),
  bootVersion: z
    .string()
    .max(40)
    .regex(/^\d[\w.-]*$/),
  javaVersion: z.string().max(3).regex(/^\d+$/),
  dependencies: z
    .array(
      z
        .string()
        .max(100)
        .regex(/^[a-z0-9][a-z0-9:._-]*$/i),
    )
    .max(MAX_SPRING_DEPENDENCIES),
});
export type SpringProjectRequest = z.infer<typeof springProjectRequest>;
