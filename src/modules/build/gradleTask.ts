import { z } from "zod";
import { describeGradleJob, findGradleLauncher } from "./gradleLauncher.ts";
import { modulePathSchema } from "./moduleTarget.ts";

const MAX_TASK_PATH_UTF16 = 512;

export const gradleTaskQuerySchema = z.strictObject({
  modulePath: modulePathSchema.optional(),
  taskPath: z
    .string()
    .max(MAX_TASK_PATH_UTF16)
    .refine(
      (path) =>
        path.startsWith(":") &&
        !path.endsWith(":") &&
        !path.includes("::") &&
        !/[/\\<>"?*|\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(path),
    ),
});

export type GradleTaskQuery = z.infer<typeof gradleTaskQuerySchema>;

export async function findGradleTaskJob(root: string, query: GradleTaskQuery) {
  const { modulePath, taskPath } = gradleTaskQuerySchema.parse(query);
  const launcher = await findGradleLauncher(root, modulePath);
  if (!launcher) return;
  const args = [
    "--no-daemon",
    "--no-configuration-cache",
    "--no-configure-on-demand",
    "--console=plain",
    taskPath,
  ];
  return describeGradleJob(launcher, args, [
    "--init-script",
    "<Grove init script>",
    ...args,
  ]);
}
