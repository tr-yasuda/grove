import { statIfPresent } from "../../platform/statIfPresent.ts";
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { findGradleDependencyJob } from "../build/gradleDependencies.ts";
import { gradleFiles } from "../build/gradleLauncher.ts";
import {
  buildModuleVersion,
  parentDirectories,
} from "../build/moduleTarget.ts";
import { editorLines, fileTextVersion } from "../editor/location.ts";
import { checked, readCheckedBytes, sameVersion } from "../git/files.ts";
import { text } from "../git/validation.ts";
import { reportIdentifiesFailedTest } from "./gradleDebugReport.ts";
import type {
  GradleDebugPreview,
  GradleDebugQuery,
} from "./gradleDebugContract.ts";

const standardReport =
  /^(?:(.*)\/)?build\/test-results\/([\w][\w-]*)\/TEST-(.+)\.xml$/u;
const settingsNames = ["settings.gradle", "settings.gradle.kts"];

export async function readGradleDebugTarget(
  root: string,
  query: GradleDebugQuery,
) {
  const match = standardReport.exec(query.report);
  if (!match || match[3] !== query.className) return;
  const [, modulePath, task] = match;
  const module = resolve(root, modulePath ?? ".");
  const projectDirectories = [module, ...parentDirectories(module, root)];
  const project = projectDirectories.find((dir) =>
    settingsNames.some((file) => statIfPresent(join(dir, file))?.isFile()),
  );
  // The launch must resolve the same build even when the worktree has no settings file.
  const buildRoot = project ?? module;
  const launcher = await findGradleDependencyJob(root, {
    modulePath: relative(root, buildRoot) || undefined,
  });
  if (!launcher) return;
  const launcherPath = resolve(launcher.cwd, launcher.exe);
  accessSync(launcherPath, constants.X_OK);
  const [report, source] = await Promise.all([
    checked(root, query.report),
    checked(
      root,
      join(
        modulePath ?? "",
        "src/test/java",
        query.className.split("$", 1)[0].replaceAll(".", "/") + ".java",
      ),
    ),
  ]);
  const [reportContent, sourceContent] = await Promise.all([
    readCheckedBytes(report).then(text),
    readCheckedBytes(source).then(text),
  ]);
  if (
    fileTextVersion(reportContent) !== query.reportVersion ||
    !reportIdentifiesFailedTest(reportContent, query) ||
    (await editorLines(sourceContent, query.line).next()).done
  )
    return;

  const worktreeInputs = projectDirectories.flatMap((dir) =>
    [...gradleFiles, "gradle.properties"].map((name) => join(dir, name)),
  );
  const moduleVersion = buildModuleVersion(
    module,
    [...launcher.moduleInputs, ...worktreeInputs],
    launcher.installedLauncher,
  );
  if (!moduleVersion) return;
  const preview: Omit<GradleDebugPreview, "execution"> = {
    directory: module,
    executable: launcherPath,
    task,
    className: query.className,
    method: query.method,
    report: query.report,
  };
  return {
    preview,
    moduleVersion,
    buildRoot,
    path: relative(root, source.file),
    version: fileTextVersion(sourceContent),
    stillPresent: () =>
      [source, report].every(
        ({ file, stat }) =>
          realpathSync(file) === file && sameVersion(lstatSync(file), stat),
      ),
  };
}
