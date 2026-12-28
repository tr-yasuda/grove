import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import { fileTextVersion } from "../editor/location.ts";
import { checked, readCheckedBytes, sameVersion } from "../git/files.ts";
import { text } from "../git/validation.ts";

const platform = process.platform;
const searchPath = () =>
  (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
const fingerprint = (stat: BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mode, stat.ctimeNs, stat.mtimeNs].join(
    ":",
  );

export function javaEnvironment() {
  // JDK 17's native launcher decodes Unix paths and argv using the locale.
  const env: NodeJS.ProcessEnv = {
    PATH: searchPath().join(delimiter),
    LC_ALL: platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
  };
  for (const name of [
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LANGUAGE",
    "TZ",
  ]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

export function javaRuntime(requiredModules = ["jdk.compiler", "jdk.jdi"]) {
  if (platform !== "linux" && platform !== "darwin") return;
  const directories = searchPath();
  const javaHome = process.env.JAVA_HOME;
  if (javaHome && isAbsolute(javaHome)) directories.push(join(javaHome, "bin"));
  for (const directory of directories) {
    try {
      const executable = realpathSync(join(directory, "java"));
      const binary = lstatSync(executable, { bigint: true });
      if (!binary.isFile()) continue;
      accessSync(executable, constants.X_OK);
      const root = dirname(dirname(executable));
      const release = join(root, "release");
      const manifest = lstatSync(release, { bigint: true });
      if (!manifest.isFile() || manifest.size > 65_536n) continue;
      const data = readFileSync(release, "utf8");
      const version = /^JAVA_VERSION="([\d][\w.\-+ ]*)"$/m.exec(data)?.[1];
      const modules = /^MODULES="([^"]*)"$/m.exec(data)?.[1]?.split(" ");
      if (
        !version ||
        Number(version.split(/[.\-+]/)[0]) < 17 ||
        !modules ||
        !requiredModules.every((module) => modules.includes(module))
      )
        continue;
      const runtimeModules = lstatSync(join(root, "lib", "modules"), {
        bigint: true,
      });
      return {
        executable,
        version,
        identity: [
          executable,
          fingerprint(binary),
          fingerprint(manifest),
          fingerprint(runtimeModules),
        ].join("\n"),
      };
    } catch {
      continue;
    }
  }
}

export function javaWorktreeIdentity(cwd: string) {
  const status = lstatSync(cwd, { bigint: true });
  if (!status.isDirectory() || realpathSync(cwd) !== cwd)
    throw Error("作業ツリーのルートが移動しました。");
  return [status.dev, status.ino, status.birthtimeNs].join(":");
}

export async function readJavaRunSource(
  cwd: string,
  path: string,
  version: string,
) {
  const fileName = basename(path);
  if (
    !fileName.endsWith(".java") ||
    fileName === "module-info.java" ||
    fileName === "package-info.java"
  )
    throw Error("main メソッドがある Java ソースを指定してください。");
  const target = await checked(cwd, path);
  const content = text(await readCheckedBytes(target));
  if (fileTextVersion(content) !== version)
    throw Error("確認した保存版が変わりました。");
  return { ...target, content, fileName };
}

export function javaSourceStillPresent(
  source: Awaited<ReturnType<typeof readJavaRunSource>>,
) {
  return (
    sameVersion(lstatSync(source.file), source.stat) &&
    realpathSync(source.file) === source.file
  );
}

export function isWithinJavaCheckout(checkout: string, path: string) {
  const remainder = relative(checkout, path);
  return (
    !isAbsolute(remainder) &&
    remainder !== ".." &&
    !remainder.startsWith(`..${sep}`)
  );
}

export async function javaTemporaryRoot(worktree: string, repository: string) {
  const [configuredRoot, worktreeRoot, repositoryRoot] = await Promise.all([
    realpath(tmpdir()),
    realpath(worktree),
    realpath(repository),
  ]);
  // A classpath entry containing the platform separator would add other directories.
  const canStageIn = (directory: string) =>
    !directory.includes(delimiter) &&
    ![worktreeRoot, repositoryRoot].some((checkout) =>
      isWithinJavaCheckout(checkout, directory),
    );
  const temporaryRoot = canStageIn(configuredRoot)
    ? configuredRoot
    : await realpath("/tmp");
  if (!canStageIn(temporaryRoot))
    throw Error(
      "作業ツリーと元のリポジトリの外に Java の一時ディレクトリを用意してください。",
    );
  return temporaryRoot;
}
