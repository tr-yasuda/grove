import { z } from "zod";

const version = z.string().regex(/^[0-9a-f]{64}$/u);
const archiveSelection = z.strictObject({
  entry: z
    .string()
    .min(7)
    .max(1024)
    .endsWith(".class")
    .refine(
      (name) =>
        !name.includes("\\") &&
        Array.from(name).every((part) => {
          const point = part.charCodeAt(0);
          return point >= 32 && point !== 127;
        }),
    ),
  archiveVersion: version,
});

export const javaBinaryRequest = z.union([
  z.strictObject({ mode: z.literal("entries") }),
  z.strictObject({ mode: z.literal("bytecode") }),
  z.strictObject({ mode: z.literal("source"), classVersion: version }),
  z.strictObject({
    mode: z.enum(["source", "bytecode"]),
    archive: archiveSelection,
  }),
]);

export type JavaBinaryRequest = z.infer<typeof javaBinaryRequest>;

export type JarClassEntry = {
  path: string;
  release: number | null;
};
