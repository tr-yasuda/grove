import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { openForRead, readExactBytes } from "../git/files.ts";
import { javaEnvironment } from "./runTarget.ts";

const LOMBOK_VERSION = "1.18.48";
// This artifact is the versioned JAR published by Project Lombok and Maven Central.
const OFFICIAL_LOMBOK_BYTES = 2_055_065n;
const OFFICIAL_LOMBOK_SHA256 =
  "85477a4655ebb2c074a9099cfb749be454449fee564d4282610df1b85f7c508b";
const MAX_DELOMBOK_OUTPUT_BYTES = 4 * 1024 * 1024;
const DELOMBOK_TIMEOUT_MS = 20_000;
const LOMBOK_UNSAFE_WARNING = `WARNING: A terminally deprecated method in sun.misc.Unsafe has been called
WARNING: sun.misc.Unsafe::objectFieldOffset has been called by lombok.permit.Permit
WARNING: Please consider reporting this to the maintainers of class lombok.permit.Permit
WARNING: sun.misc.Unsafe::objectFieldOffset will be removed in a future release
`;
const execute = promisify(execFile);

export type LombokJarFailure = {
  kind: "jarMissing" | "jarInvalid";
  version: string;
};

export async function readLombokJar(): Promise<
  { kind: "verified"; bytes: Buffer; version: string } | LombokJarFailure
> {
  const path = process.env.GROVE_LOMBOK_JAR;
  if (!path || !isAbsolute(path))
    return { kind: "jarMissing", version: LOMBOK_VERSION };
  const invalid = { kind: "jarInvalid", version: LOMBOK_VERSION } as const;
  try {
    const file = await openForRead(await realpath(path));
    try {
      const status = await file.stat({ bigint: true });
      if (!status.isFile() || status.size !== OFFICIAL_LOMBOK_BYTES)
        return invalid;
      const bytes = await readExactBytes(file, Number(status.size), () =>
        Error("Lombok JAR changed"),
      );
      if (
        createHash("sha256").update(bytes).digest("hex") ===
        OFFICIAL_LOMBOK_SHA256
      )
        return { kind: "verified", bytes, version: LOMBOK_VERSION } as const;
    } finally {
      await file.close();
    }
  } catch {
    return invalid;
  }
  return invalid;
}

export async function runDelombok(
  executable: string,
  directory: string,
  sourcePath: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const execution = execute(
    executable,
    [
      "-Xmx256m",
      "-Dfile.encoding=UTF-8",
      "-Dstdout.encoding=UTF-8",
      "-Djava.io.tmpdir=.",
      "-XX:+DisableAttachMechanism",
      "-XX:-CreateCoredumpOnCrash",
      "-jar",
      "lombok.jar",
      "delombok",
      "--print",
      "--onlyChanged",
      "--disable-preview",
      "--encoding=UTF-8",
      "--format=generatedelombokcomment:skip",
      "--classpath=lombok.jar",
      "--sourcepath=empty",
      "--module-path=empty",
      sourcePath,
    ],
    {
      cwd: directory,
      env: { LC_ALL: javaEnvironment().LC_ALL },
      signal,
      timeout: DELOMBOK_TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer: MAX_DELOMBOK_OUTPUT_BYTES,
    },
  );
  const closed = new Promise<void>((resolve) =>
    execution.child.once("close", () => resolve()),
  );
  try {
    const { stdout, stderr } = await execution;
    // JEP 498 reports the pinned JAR's own Unsafe use. Source or config
    // diagnostics can accompany it even when delombok exits successfully.
    if (stderr && stderr !== LOMBOK_UNSAFE_WARNING)
      return { kind: "diagnostics" } as const;
    return { kind: "output", stdout } as const;
  } catch (error) {
    signal.throwIfAborted();
    const failure = error as NodeJS.ErrnoException;
    if (failure.code === "ENOENT") return { kind: "jdk" } as const;
    return { kind: "failed" } as const;
  } finally {
    await closed;
  }
}
