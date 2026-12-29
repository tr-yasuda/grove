import { lstatSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { readExactBytes, sameVersion } from "../git/files.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import { readKarmaReport, type KarmaCapture } from "./karmaReport.ts";
import {
  cleanupKarmaOutput,
  KARMA_RESULTS_DIRECTORY,
  karmaDirectoryIdentity,
} from "./karmaOutputCleanup.ts";

export const KARMA_JUNIT_DIRECTORY = "GROVE_KARMA_JUNIT_DIR";
const MAX_JUNIT_BYTES = 512 * 1024;
export class KarmaOutput {
  readonly path: string;
  private readonly root: string;
  private readonly rootIdentity: string;
  private readonly parent: string;
  private readonly parentIdentity: string;
  private readonly identity: string;
  private closed = false;

  constructor() {
    try {
      this.root = realpathSync(tmpdir());
      const rootIdentity = karmaDirectoryIdentity(
        lstatSync(this.root, { bigint: true }),
      );
      if (!rootIdentity) throw Error();
      this.rootIdentity = rootIdentity;
      this.parent = mkdtempSync(join(this.root, "grove-karma-"));
      this.path = join(this.parent, KARMA_RESULTS_DIRECTORY);
      mkdirSync(this.path, { mode: 0o700 });
      const parentIdentity = karmaDirectoryIdentity(
        lstatSync(this.parent, { bigint: true }),
      );
      const identity = karmaDirectoryIdentity(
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
        KARMA_RESULTS_DIRECTORY,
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
            karmaDirectoryIdentity(after) !== this.identity ||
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
    try {
      await cleanupKarmaOutput({
        root: this.root,
        rootIdentity: this.rootIdentity,
        parentName: basename(this.parent),
        parentIdentity: this.parentIdentity,
        outputIdentity: this.identity,
      });
      this.closed = true;
    } catch {
      throw Error("Karma の一時出力先を片付けられませんでした。");
    }
  }
}
