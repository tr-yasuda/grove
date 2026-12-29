import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstatSync,
  opendirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  type BigIntStats,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const KARMA_RESULTS_DIRECTORY = "junit";
// Cleanup processes only the private output directory after the task exits.
const CLEANUP_TIMEOUT_MS = 3_000;
const cleanupProcess = promisify(execFile);

export function karmaDirectoryIdentity(stat: BigIntStats) {
  if (stat.isDirectory()) return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

export async function cleanupKarmaOutput({
  root,
  rootIdentity,
  parentName,
  parentIdentity,
  outputIdentity,
}: {
  root: string;
  rootIdentity: string;
  parentName: string;
  parentIdentity: string;
  outputIdentity: string;
}) {
  await cleanupProcess(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      rootIdentity,
      parentName,
      parentIdentity,
      outputIdentity,
    ],
    {
      cwd: root,
      env: { ELECTRON_RUN_AS_NODE: "1" },
      killSignal: "SIGKILL",
      timeout: CLEANUP_TIMEOUT_MS,
      maxBuffer: 4096,
    },
  );
}

function verifyDirectory(name: string, expected: string) {
  if (karmaDirectoryIdentity(lstatSync(name, { bigint: true })) !== expected)
    throw Error();
}

function cleanupFromCurrentDirectory(
  rootIdentity: string,
  parentName: string,
  parentIdentity: string,
  outputIdentity: string,
) {
  if (!/^grove-karma-[A-Za-z0-9]{6,}$/u.test(parentName)) throw Error();
  verifyDirectory(".", rootIdentity);
  verifyDirectory(parentName, parentIdentity);
  process.chdir(parentName);
  verifyDirectory(".", parentIdentity);
  verifyDirectory(KARMA_RESULTS_DIRECTORY, outputIdentity);

  process.chdir("..");
  verifyDirectory(".", rootIdentity);
  verifyDirectory(parentName, parentIdentity);
  const cleanupName = `grove-karma-cleanup-${randomUUID()}`;
  renameSync(parentName, cleanupName);
  verifyDirectory(cleanupName, parentIdentity);
  process.chdir(cleanupName);
  verifyDirectory(".", parentIdentity);
  verifyDirectory(KARMA_RESULTS_DIRECTORY, outputIdentity);
  process.chdir(KARMA_RESULTS_DIRECTORY);
  verifyDirectory(".", outputIdentity);

  // The child's current directory stays on the verified inode even if
  // another process moves it. Unlink only names returned from that directory.
  const entries = opendirSync(".");
  try {
    for (let entry = entries.readSync(); entry; entry = entries.readSync())
      unlinkSync(entry.name);
  } finally {
    entries.closeSync();
  }

  process.chdir("..");
  verifyDirectory(".", parentIdentity);
  verifyDirectory(KARMA_RESULTS_DIRECTORY, outputIdentity);
  rmdirSync(KARMA_RESULTS_DIRECTORY);
  process.chdir("..");
  verifyDirectory(".", rootIdentity);
  verifyDirectory(cleanupName, parentIdentity);
  rmdirSync(cleanupName);
}

if (import.meta.main) {
  const [rootIdentity, parentName, parentIdentity, outputIdentity] =
    process.argv.slice(2);
  try {
    cleanupFromCurrentDirectory(
      rootIdentity,
      parentName,
      parentIdentity,
      outputIdentity,
    );
  } catch {
    process.exitCode = 1;
  }
}
