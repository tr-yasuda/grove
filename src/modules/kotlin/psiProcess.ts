import { constants } from "node:fs";
import {
  access,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { kotlinToolPath, runKotlinTool } from "./toolProcess.ts";

async function compilerLibrary() {
  for (const directory of kotlinToolPath()) {
    const executable = join(directory, "kotlinc");
    try {
      await access(executable, constants.X_OK);
    } catch {
      continue;
    }
    const library = join(dirname(await realpath(executable)), "..", "lib");
    await access(join(library, "kotlin-compiler.jar"), constants.R_OK);
    return library;
  }
}

export async function runKotlinPsi(
  program: { className: string; temporaryPrefix: string; source: string },
  input: Buffer,
  signal: AbortSignal,
  temporaryRoot: string,
) {
  if (signal.aborted) return { kind: "cancelled" } as const;
  const library = await compilerLibrary().catch(() => undefined);
  if (!library) return { kind: "unavailable" } as const;
  const directory = await mkdtemp(join(temporaryRoot, program.temporaryPrefix));
  try {
    // A relative classpath also works when the installation or TMPDIR contains a colon.
    await symlink(library, join(directory, "compiler"), "dir");
    const launcher = `${program.className}.java`;
    await writeFile(join(directory, launcher), program.source, {
      mode: 0o600,
      signal,
    });
    return await runKotlinTool(
      "java",
      [
        "-Xmx512m",
        // Each JVM handles one PSI request, so C1 avoids profiling and C2 startup costs.
        "-XX:TieredStopAtLevel=1",
        "-Dfile.encoding=UTF-8",
        "-Djava.awt.headless=true",
        "-cp",
        "compiler/kotlin-compiler.jar",
        launcher,
      ],
      directory,
      signal,
      input,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
