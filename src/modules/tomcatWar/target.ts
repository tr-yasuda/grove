import { createHash } from "node:crypto";
import {
  realpath,
  readdir,
  mkdir,
  mkdtemp,
  open,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  delimiter,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import {
  checkedRegularFile,
  openForRead,
  readCheckedBytes,
  sameVersion,
} from "../git/files.ts";
import { javaRuntime, javaWorktreeIdentity } from "../java/runTarget.ts";
import type { TomcatWarFailure } from "./contract.ts";

const MAX_WAR_BYTES = 256 * 1024 * 1024;
const MAX_LIBRARY_BYTES = 64 * 1024 * 1024;
const MAX_LIBRARY_FILES = 128;
const MAX_RELEASE_NOTES_BYTES = 64 * 1024;

export class TomcatTargetError extends Error {
  readonly kind: TomcatWarFailure;

  constructor(kind: TomcatWarFailure) {
    super(kind);
    this.kind = kind;
  }
}

type Artifact = { path: string; bytes: number; digest: string };

async function writeStaging<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch {
    throw new TomcatTargetError("staging");
  }
}

async function artifact(
  root: string,
  path: string,
  limit: number,
  stagingFile?: string,
  signal?: AbortSignal,
): Promise<Artifact> {
  const { file, stat } = await checkedRegularFile(root, path);
  if (stat.size === 0 || stat.size > limit) throw Error("Invalid archive size");
  const source = await openForRead(file);
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    if (!sameVersion(await source.stat(), stat)) throw Error("Archive changed");
    const output =
      stagingFile && (await writeStaging(() => open(stagingFile, "wx", 0o600)));
    try {
      for await (const data of source.createReadStream({
        start: 0,
        end: stat.size - 1,
        autoClose: false,
        signal,
      })) {
        const chunk = Buffer.from(data);
        bytes += chunk.byteLength;
        hash.update(chunk);
        if (output) await writeStaging(() => output.writeFile(chunk));
      }
      const current = await checkedRegularFile(root, path);
      if (
        bytes !== stat.size ||
        !sameVersion(await source.stat(), stat) ||
        !sameVersion(current.stat, stat)
      )
        throw Error("Archive changed");
      return { path, bytes, digest: hash.digest("hex") };
    } finally {
      if (output) await writeStaging(() => output.close());
    }
  } finally {
    await source.close();
  }
}

export async function tomcatWarTarget(cwd: string, war: string, home: string) {
  const java = javaRuntime();
  if (!java) throw new TomcatTargetError("jdk");
  const worktree = javaWorktreeIdentity(cwd);
  let archive: Artifact;
  try {
    if (!war.endsWith(".war")) throw Error("Select a WAR file");
    archive = await artifact(cwd, war, MAX_WAR_BYTES);
  } catch {
    throw new TomcatTargetError("war");
  }
  try {
    if (!isAbsolute(home)) throw Error("Select the Tomcat installation");
    const tomcatHome = await realpath(home);
    const release = await checkedRegularFile(tomcatHome, "RELEASE-NOTES");
    if (release.stat.size > MAX_RELEASE_NOTES_BYTES)
      throw Error("Invalid release notes size");
    const tomcatVersion = /^\s*Apache Tomcat Version (10\.1\.\d+)\s*$/m.exec(
      (await readCheckedBytes(release)).toString("utf8"),
    )?.[1];
    if (!tomcatVersion) throw Error("Select Apache Tomcat 10.1");
    const jarFiles = (await readdir(join(tomcatHome, "lib")))
      .filter((name) => name.endsWith(".jar"))
      .sort();
    if (
      jarFiles.length > MAX_LIBRARY_FILES ||
      !jarFiles.includes("catalina.jar") ||
      jarFiles.includes("tomcat-juli.jar")
    )
      throw Error("Invalid Tomcat classpath");
    const libraries = [
      await artifact(tomcatHome, "bin/tomcat-juli.jar", MAX_LIBRARY_BYTES),
    ];
    for (const name of jarFiles)
      libraries.push(
        await artifact(tomcatHome, `lib/${name}`, MAX_LIBRARY_BYTES),
      );
    return {
      cwd,
      worktree,
      archive,
      java,
      tomcatHome,
      tomcatVersion,
      libraries,
    };
  } catch {
    throw new TomcatTargetError("tomcat");
  }
}

export type TomcatWarTarget = Awaited<ReturnType<typeof tomcatWarTarget>>;

function hasSameBytes(current: Artifact, expected: Artifact) {
  return current.bytes === expected.bytes && current.digest === expected.digest;
}

export async function stageTomcatWar(
  staging: string,
  target: TomcatWarTarget,
  launcher: string,
  signal: AbortSignal,
) {
  const { java, cwd, worktree, archive, tomcatHome, libraries } = target;
  const verifiedRuntime = () =>
    javaWorktreeIdentity(cwd) === worktree &&
    javaRuntime()?.identity === java.identity;
  if (!verifiedRuntime()) throw new TomcatTargetError("changed");

  for (const directory of ["jars", "probes", "webapps"])
    await writeStaging(() => mkdir(join(staging, directory)));
  const stagedWar = join(staging, "application.war");
  const stagedSource = join(staging, "GroveTomcat.java");
  await writeStaging(() =>
    writeFile(stagedSource, launcher, { flag: "wx", mode: 0o600 }),
  );
  try {
    const copiedWar = await artifact(
      cwd,
      archive.path,
      MAX_WAR_BYTES,
      stagedWar,
      signal,
    );
    if (!hasSameBytes(copiedWar, archive)) throw Error("WAR changed");
    for (const library of libraries) {
      const name = basename(library.path);
      const copiedLibrary = await artifact(
        tomcatHome,
        library.path,
        MAX_LIBRARY_BYTES,
        join(staging, "jars", name),
        signal,
      );
      if (!hasSameBytes(copiedLibrary, library)) throw Error("Tomcat changed");
    }
    if (!verifiedRuntime()) throw Error("Execution target changed");
  } catch (error) {
    if (error instanceof TomcatTargetError) throw error;
    throw new TomcatTargetError("changed");
  }
  return { stagedWar, stagedSource };
}

export async function createTomcatBase(cwd: string, repository: string) {
  const root = await writeStaging(() => realpath("/tmp"));
  for (const checkout of [cwd, repository]) {
    const path = relative(await realpath(checkout), root);
    if (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
      throw new TomcatTargetError("staging");
  }
  if (root.includes(delimiter)) throw new TomcatTargetError("staging");
  return writeStaging(() => mkdtemp(join(root, "grove-tomcat-")));
}

export function removeTomcatBase(staging: string) {
  return rm(staging, { recursive: true, force: true });
}
