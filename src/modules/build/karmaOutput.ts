import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { lstat, opendir, rename, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readExactBytes, sameVersion } from "../git/files.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import { readKarmaReport, type KarmaCapture } from "./karmaReport.ts";

export const KARMA_JUNIT_DIRECTORY = "GROVE_KARMA_JUNIT_DIR";
const MAX_JUNIT_BYTES = 512 * 1024;
const RESULTS_DIRECTORY = "junit";

function directoryIdentity(stat: BigIntStats) {
  if (stat.isDirectory()) return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

export class KarmaOutput {
  readonly path: string;
  private readonly parent: string;
  private readonly parentIdentity: string;
  private readonly identity: string;
  private closed = false;

  constructor() {
    try {
      this.parent = mkdtempSync(join(realpathSync(tmpdir()), "grove-karma-"));
      this.path = join(this.parent, RESULTS_DIRECTORY);
      mkdirSync(this.path, { mode: 0o700 });
      const parentIdentity = directoryIdentity(
        lstatSync(this.parent, { bigint: true }),
      );
      const identity = directoryIdentity(
        lstatSync(this.path, { bigint: true }),
      );
      if (!parentIdentity || !identity) throw Error();
      this.parentIdentity = parentIdentity;
      this.identity = identity;
    } catch {
      throw Error("Karma の一時出力先を作成できませんでした。");
    }
  }

  async read(): Promise<KarmaCapture> {
    const unsafe = { summary: { status: "unsafe" } } as const;
    try {
      return await withWorktreeDirectory(
        this.parent,
        RESULTS_DIRECTORY,
        async (directory) => {
          if (directory.identity !== this.identity) return unsafe;
          const before = await lstat(this.path, { bigint: true });
          const entries = await opendir(directory.path, { bufferSize: 2 });
          let report;
          try {
            report = await entries.read();
            if (!report) return { summary: { status: "missing" } };
            if (await entries.read())
              return { summary: { status: "multiple" } };
          } finally {
            await entries.close();
          }
          if (!report.isFile() || !/^TESTS-.+\.xml$/u.test(report.name))
            return unsafe;

          const file = await directory.openRegularFile(report.name);
          let bytes: Buffer;
          try {
            const original = await file.stat();
            if (original.size > MAX_JUNIT_BYTES)
              return { summary: { status: "tooLarge" } };
            bytes = await readExactBytes(file, original.size, () =>
              Error("Karma のレポートが読み取り中に変更されました。"),
            );
            const current = await lstat(join(directory.path, report.name));
            if (
              !sameVersion(await file.stat(), original) ||
              !sameVersion(current, original)
            )
              return unsafe;
          } finally {
            await file.close();
          }
          const after = await lstat(this.path, { bigint: true });
          if (
            directoryIdentity(after) !== this.identity ||
            after.mtimeNs !== before.mtimeNs ||
            after.ctimeNs !== before.ctimeNs
          )
            return unsafe;

          let xml: string;
          try {
            xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          } catch {
            return { summary: { status: "invalid" } };
          }
          return readKarmaReport(xml);
        },
      );
    } catch {
      return unsafe;
    }
  }

  async close() {
    if (this.closed) return;
    const changed = () => Error("Karma の一時出力先を片付けられませんでした。");
    try {
      await withWorktreeDirectory(this.parent, ".", async (parent) => {
        if (parent.identity !== this.parentIdentity) throw changed();
        const output = join(parent.path, RESULTS_DIRECTORY);
        if (
          directoryIdentity(await lstat(output, { bigint: true })) !==
          this.identity
        )
          throw changed();
        // Move the verified child off the path known to the task. Recheck
        // the moved entry before unlinking any of its files.
        const cleanupName = `.cleanup-${randomUUID()}`;
        const cleanupPath = join(parent.path, cleanupName);
        await rename(output, cleanupPath);
        await withWorktreeDirectory(
          this.parent,
          cleanupName,
          async (cleanup) => {
            if (cleanup.identity !== this.identity) throw changed();
            const entries = await opendir(cleanup.path);
            for await (const entry of entries) {
              // unlink never descends into an unexpected directory or follows a symlink.
              await unlink(join(cleanup.path, entry.name));
            }
          },
        );
        if (
          directoryIdentity(await lstat(cleanupPath, { bigint: true })) !==
          this.identity
        )
          throw changed();
        await rmdir(cleanupPath);
      });
      if (
        directoryIdentity(await lstat(this.parent, { bigint: true })) !==
        this.parentIdentity
      )
        throw changed();
      await rmdir(this.parent);
      this.closed = true;
    } catch {
      throw changed();
    }
  }
}
