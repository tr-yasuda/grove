import { z } from "zod";
import { describeGradleJob, findGradleLauncher } from "./gradleLauncher.ts";
import { modulePathSchema } from "./moduleTarget.ts";

const MAX_GRADLE_OPTION_UTF16 = 512;
const gradleOption = z
  .string()
  .min(1)
  .max(MAX_GRADLE_OPTION_UTF16)
  .refine(
    (value) =>
      value === value.trim() &&
      !value.startsWith("-") &&
      !/\p{Cc}/u.test(value),
  );

export const gradleDependencyQuerySchema = z
  .strictObject({
    modulePath: modulePathSchema.optional(),
    configuration: gradleOption.optional(),
    dependency: gradleOption.optional(),
  })
  .refine(({ configuration, dependency }) => !dependency || !!configuration);

export type GradleDependencyQuery = z.infer<typeof gradleDependencyQuerySchema>;

export async function findGradleDependencyJob(
  root: string,
  query: GradleDependencyQuery,
) {
  const { modulePath, configuration, dependency } =
    gradleDependencyQuerySchema.parse(query);
  const launcher = await findGradleLauncher(root, modulePath);
  if (!launcher) return;
  const args = [
    "--offline",
    "--no-daemon",
    "--no-scan",
    "--console=plain",
    dependency ? "dependencyInsight" : "dependencies",
  ];
  if (configuration) args.push(`--configuration=${configuration}`);
  if (dependency) args.push(`--dependency=${dependency}`);
  return describeGradleJob(launcher, args);
}
