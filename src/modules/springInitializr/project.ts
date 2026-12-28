import { execFile } from "node:child_process";
import { constants, type BigIntStats } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rmdir,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import {
  publishDirectory,
  supportsDirectoryPublication,
} from "../../platform/publishDirectory.ts";
import { readSpringArchive } from "./archive.ts";
import { downloadSpringProject } from "./client.ts";
import type { SpringProjectRequest } from "./request.ts";

const exec = promisify(execFile);
const GIT_COMMAND_TIMEOUT_MS = 15_000;
const directoryFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

const fdPath = (directory: FileHandle) => `/proc/self/fd/${directory.fd}`;
type DirectoryIdentity = { dev: bigint; ino: bigint; birthtimeNs: bigint };
const sameDirectory = (first: DirectoryIdentity, second: DirectoryIdentity) =>
  first.dev === second.dev &&
  first.ino === second.ino &&
  first.birthtimeNs === second.birthtimeNs;

export type SpringProjectParent = { path: string; identity: DirectoryIdentity };
export type SpringProjectResult =
  | {
      kind:
        | "selection-expired"
        | "busy"
        | "unsupported"
        | "publication-unavailable"
        | "destination-unavailable"
        | "download-failed"
        | "archive-invalid";
    }
  | {
      kind:
        | "created"
        | "write-failed"
        | "git-failed"
        | "destination-changed"
        | "publish-conflict"
        | "publish-failed"
        | "publish-uncertain";
      path: string;
    };

export async function selectSpringProjectParent(
  path: string,
): Promise<SpringProjectParent> {
  const canonical = await realpath(path);
  const identity = await lstat(canonical, { bigint: true });
  if (!identity.isDirectory())
    throw Error("Choose a project parent directory.");
  return { path: canonical, identity };
}

async function initializeRepository(cwd: string, generatedFiles: string[]) {
  // Templates, hooks, filesystem monitors, and clean filters can run programs.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
  );
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  const run = (...args: string[]) =>
    exec("git", args, { cwd, env, timeout: GIT_COMMAND_TIMEOUT_MS });
  for (const path of generatedFiles)
    if (!(await lstat(join(cwd, path))).isFile())
      throw Error("Generated Spring project file changed.");
  await mkdir(join(cwd, ".git"), { mode: 0o700 });
  await run("init", "--quiet", "--initial-branch=main", "--template=");
  await run("--literal-pathspecs", "add", "--force", "--", ...generatedFiles);
  await run(
    "-c",
    "user.name=Grove",
    "-c",
    "user.email=grove@localhost",
    "commit",
    "--quiet",
    "-m",
    "Create Spring Boot project",
  );
}

export async function createSpringProject(
  parent: SpringProjectParent,
  request: Omit<SpringProjectRequest, "parentId">,
): Promise<SpringProjectResult> {
  if (process.platform !== "linux") return { kind: "unsupported" };
  const expected = join(parent.path, request.artifactId);
  const selected = await open(parent.path, directoryFlags).catch(
    () => undefined,
  );
  if (!selected) return { kind: "destination-unavailable" };
  try {
    const atDestination = async () => {
      const named = await lstat(parent.path, { bigint: true }).catch(
        () => undefined,
      );
      return (
        named?.isDirectory() &&
        sameDirectory(named, parent.identity) &&
        sameDirectory(await selected.stat({ bigint: true }), parent.identity) &&
        (await realpath(fdPath(selected)).catch(() => undefined)) ===
          parent.path
      );
    };
    if (!(await atDestination())) return { kind: "destination-unavailable" };
    const existing = await lstat(
      join(fdPath(selected), request.artifactId),
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (existing) return { kind: "destination-unavailable" };

    const work = await mkdtemp(join(fdPath(selected), ".grove-spring-"));
    const stagingName = basename(work);
    const stagingPath = join(parent.path, stagingName);
    const staging = await open(work, directoryFlags);
    const owner = process.geteuid?.();
    const privateStaging = (info: BigIntStats) =>
      owner !== undefined &&
      info.uid === BigInt(owner) &&
      (info.mode & 0o077n) === 0n;
    let ownedStaging = false;
    try {
      const opened = await staging.stat({ bigint: true });
      const atStagingName = async () => {
        const named = await lstat(work, { bigint: true }).catch(
          () => undefined,
        );
        return (
          named?.isDirectory() &&
          privateStaging(named) &&
          sameDirectory(named, opened)
        );
      };
      ownedStaging = privateStaging(opened) && Boolean(await atStagingName());
      if (!ownedStaging) return { kind: "destination-unavailable" };
      if (!(await supportsDirectoryPublication(staging.fd)))
        return { kind: "publication-unavailable" };
      let archive: Buffer;
      try {
        archive = await downloadSpringProject(request);
      } catch {
        return { kind: "download-failed" };
      }
      let entries: Awaited<ReturnType<typeof readSpringArchive>>;
      try {
        entries = await readSpringArchive(archive);
      } catch {
        return { kind: "archive-invalid" };
      }
      if (!(await atDestination()) || !(await atStagingName()))
        return { kind: "destination-unavailable" };

      const project = join(fdPath(staging), "project");
      const recoveryPath = async () =>
        join(
          await realpath(fdPath(staging)).catch(() => stagingPath),
          "project",
        );
      await mkdir(project, { mode: 0o700 });
      try {
        for (const entry of entries) {
          const file = join(project, entry.path);
          if (!entry.body) await mkdir(file);
          else
            await writeFile(file, entry.body, {
              flag: "wx",
              mode: entry.path === "mvnw" ? 0o700 : 0o644,
            });
        }
      } catch {
        return { kind: "write-failed", path: await recoveryPath() };
      }
      try {
        const generatedFiles = entries
          .filter(({ body }) => body)
          .map(({ path }) => path);
        await initializeRepository(project, generatedFiles);
      } catch {
        return { kind: "git-failed", path: await recoveryPath() };
      }
      if (!(await atDestination()) || !(await atStagingName()))
        return { kind: "destination-changed", path: await recoveryPath() };
      const prepared = await lstat(project, { bigint: true });
      const publication = await publishDirectory(
        staging.fd,
        selected.fd,
        "project",
        request.artifactId,
      );
      const destination = join(fdPath(selected), request.artifactId);
      const published = await lstat(destination, { bigint: true }).catch(
        () => undefined,
      );
      if (published && sameDirectory(prepared, published)) {
        return (await atDestination())
          ? { kind: "created", path: expected }
          : {
              kind: "destination-changed",
              path: join(await realpath(fdPath(selected)), request.artifactId),
            };
      }
      const remaining = await lstat(project, { bigint: true }).catch(
        () => undefined,
      );
      if (!remaining || !sameDirectory(prepared, remaining))
        return { kind: "publish-uncertain", path: expected };
      return {
        kind: publication === "exists" ? "publish-conflict" : "publish-failed",
        path: await recoveryPath(),
      };
    } finally {
      try {
        const installed = await lstat(work, { bigint: true }).catch(
          () => undefined,
        );
        const parentPermissions = await selected.stat({ bigint: true });
        // A shared parent permits another account to replace the name between
        // lstat and rmdir. Leave the empty staging directory in that case.
        if (
          ownedStaging &&
          owner !== undefined &&
          parentPermissions.uid === BigInt(owner) &&
          (parentPermissions.mode & 0o022n) === 0n &&
          installed?.isDirectory() &&
          privateStaging(installed) &&
          sameDirectory(await staging.stat({ bigint: true }), installed)
        )
          await rmdir(work).catch(() => {});
      } finally {
        await staging.close();
      }
    }
  } catch {
    return { kind: "destination-unavailable" };
  } finally {
    await selected.close();
  }
}
