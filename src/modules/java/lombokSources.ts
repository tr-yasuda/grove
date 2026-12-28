import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Store } from "../../store.ts";
import { fileTextVersion } from "../editor/location.ts";
import { read as readWorktreeFile } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  readLombokConfiguration,
  sameLombokConfiguration,
  type LombokConfigFailure,
} from "./lombokConfiguration.ts";
import {
  isWithinJavaCheckout,
  javaRuntime,
  javaTemporaryRoot,
} from "./runTarget.ts";
import {
  readLombokJar,
  runDelombok,
  type LombokJarFailure,
} from "./lombokProcess.ts";

export const MAX_LOMBOK_SOURCE_BYTES = 512 * 1024;
const MAX_CONCURRENT_PREVIEWS = 2;

type Failure =
  | "cancelled"
  | "busy"
  | "tooLarge"
  | "jdk"
  | "diagnostics"
  | "failed"
  | "changed"
  | LombokConfigFailure;
type ToolVersions = { lombokVersion: string; javaVersion: string };
export type LombokResult =
  | LombokJarFailure
  | { kind: Failure }
  | ({ kind: "unchanged" } & ToolVersions)
  | ({ kind: "expanded"; before: string; after: string } & ToolVersions);

export class LombokSources {
  private closing = false;
  private readonly pending = new Map<
    string,
    { controller: AbortController; settled: Promise<LombokResult> }
  >();

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  readonly api = {
    lombokSource: async (
      session: string,
      path: string,
      requestId: string,
      original: string,
      version: string,
    ): Promise<LombokResult> => {
      if (this.closing) return { kind: "cancelled" };
      if (
        this.pending.has(requestId) ||
        this.pending.size >= MAX_CONCURRENT_PREVIEWS
      )
        return { kind: "busy" };
      const controller = new AbortController();
      const settled = this.expand(
        session,
        path,
        original,
        version,
        controller.signal,
      );
      this.pending.set(requestId, { controller, settled });
      try {
        const result = await settled;
        return controller.signal.aborted ? { kind: "cancelled" } : result;
      } catch {
        return { kind: controller.signal.aborted ? "cancelled" : "failed" };
      } finally {
        this.pending.delete(requestId);
      }
    },
    cancelLombokSource: (requestId: string) =>
      this.pending.get(requestId)?.controller.abort(),
  };

  cancelAll() {
    for (const { controller } of this.pending.values()) controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.pending.values()].map(({ settled }) => settled),
    );
  }

  private async expand(
    session: string,
    path: string,
    original: string,
    version: string,
    signal: AbortSignal,
  ): Promise<LombokResult> {
    if (Buffer.byteLength(original) > MAX_LOMBOK_SOURCE_BYTES)
      return { kind: "tooLarge" };
    const { cwd, repo } = this.store.get(session);
    const readInputs = () =>
      withWorktreeLock(cwd, async () => {
        const changed = { kind: "changed" } as const;
        try {
          signal.throwIfAborted();
          const current = this.store.get(session);
          if (current.archived || current.cwd !== cwd || current.repo !== repo)
            return changed;
          await assertOwner(cwd, repo, session.slice(0, 8), "session", signal);
          if (fileTextVersion(await readWorktreeFile(cwd, path)) !== version)
            return changed;
        } catch {
          return changed;
        }
        return readLombokConfiguration(cwd, path);
      });
    const configuration = await readInputs();
    if (configuration.kind !== "configuration") return configuration;
    const jar = await readLombokJar();
    if (jar.kind !== "verified") return jar;
    signal.throwIfAborted();
    const runtime = javaRuntime(["jdk.compiler"]);
    if (
      !runtime ||
      isWithinJavaCheckout(await realpath(cwd), runtime.executable) ||
      isWithinJavaCheckout(await realpath(repo), runtime.executable)
    )
      return { kind: "jdk" };
    const directory = await mkdtemp(
      join(await javaTemporaryRoot(cwd, repo), "grove-lombok-"),
    );
    try {
      await mkdir(join(directory, "empty"));
      await writeFile(join(directory, "lombok.jar"), jar.bytes);
      await writeFile(
        join(directory, "lombok.config"),
        "config.stopBubbling = true\n",
      );
      const sourcePath = `tree/${path}`;
      await mkdir(join(directory, dirname(sourcePath)), { recursive: true });
      for (const config of configuration.files)
        await writeFile(join(directory, "tree", config.path), config.content);
      await writeFile(
        join(directory, sourcePath),
        original.replace(/^\uFEFF/u, ""),
      );
      const result = await runDelombok(
        runtime.executable,
        directory,
        sourcePath,
        signal,
      );
      if (result.kind !== "output") return result;
      const current = await readInputs();
      if (
        current.kind !== "configuration" ||
        !sameLombokConfiguration(configuration.files, current.files)
      )
        return { kind: "changed" };
      const versions = {
        lombokVersion: jar.version,
        javaVersion: runtime.version,
      };
      return result.stdout
        ? {
            kind: "expanded",
            before: original,
            after: result.stdout,
            ...versions,
          }
        : { kind: "unchanged", ...versions };
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  }
}
