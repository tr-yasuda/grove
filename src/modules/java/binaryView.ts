import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkedRegularFile,
  readCheckedBytes,
  sameVersion,
} from "../git/files.ts";
import type { JavaBinaryRequest } from "./binaryContract.ts";
import {
  disassembleStagedClass,
  inJavaScratchDirectory,
  runJavaAnalysis,
} from "./java.ts";
import {
  inspectJar,
  readDecompiledClass,
  readJarEntries,
} from "./jarArchive.ts";
import { verifiedVineflower } from "./vineflowerTool.ts";

const MAX_CLASS_BYTES = 8 * 1024 * 1024;
const MAX_JAR_BYTES = 32 * 1024 * 1024;
const PARTIAL_OUTPUT = "Grove: Vineflower could not reconstruct this method.";

export async function readJavaBinary(cwd: string, path: string) {
  const archive = /\.jar$/i.test(path);
  if (!archive && !/\.class$/i.test(path))
    throw Error("Select a .class or .jar file.");
  const target = await checkedRegularFile(cwd, path);
  if (target.stat.size > (archive ? MAX_JAR_BYTES : MAX_CLASS_BYTES))
    throw Error(archive ? "JAR exceeds 32 MiB." : "Class exceeds 8 MiB.");
  const bytes = await readCheckedBytes(target);
  const { stat } = await checkedRegularFile(cwd, path);
  if (!sameVersion(stat, target.stat))
    throw Error("The file changed while it was being read.");
  if (!archive && (bytes.length < 4 || bytes.readUInt32BE(0) !== 0xcafebabe))
    throw Error("Invalid Java class file.");
  return { bytes, stat: target.stat, archive };
}

export async function verifyJavaBinary(
  cwd: string,
  path: string,
  snapshot: Awaited<ReturnType<typeof readJavaBinary>>,
) {
  const { stat } = await checkedRegularFile(cwd, path);
  if (!sameVersion(stat, snapshot.stat))
    throw Error("The file changed. Reload the preview before trying again.");
}

export async function viewJavaBinary(
  snapshot: Awaited<ReturnType<typeof readJavaBinary>>,
  request: JavaBinaryRequest,
  signal?: AbortSignal,
) {
  const binaryVersion = createHash("sha256")
    .update(snapshot.bytes)
    .digest("hex");
  if (request.mode === "entries") {
    if (!snapshot.archive) throw Error("Select a .jar file.");
    const entries = await inJavaScratchDirectory(async (directory) =>
      readJarEntries(
        await inspectJar(directory, snapshot.bytes, "entries", signal),
      ),
    );
    return { mode: request.mode, entries, archiveVersion: binaryVersion };
  }
  const selection = "archive" in request ? request.archive : undefined;
  if (snapshot.archive) {
    if (selection?.archiveVersion !== binaryVersion)
      throw Error(
        "The JAR changed. Reload its class list before trying again.",
      );
  } else if (
    selection ||
    ("classVersion" in request && request.classVersion !== binaryVersion)
  ) {
    throw Error("The class changed. Reload its bytecode before trying again.");
  }

  return inJavaScratchDirectory(async (directory) => {
    await mkdir(join(directory, "classes"));
    if (selection) {
      await inspectJar(
        directory,
        snapshot.bytes,
        request.mode,
        signal,
        selection.entry,
      );
    } else {
      await writeFile(join(directory, "classes", "Main.class"), snapshot.bytes);
    }
    if (request.mode === "bytecode") {
      const text = await disassembleStagedClass(
        directory,
        "classes/Main.class",
        signal,
      );
      return { mode: request.mode, text, binaryVersion };
    }
    const tool = await verifiedVineflower();
    await writeFile(join(directory, "vineflower.jar"), tool);
    try {
      await runJavaAnalysis(
        directory,
        [
          "-jar",
          "vineflower.jar",
          "--log-level=error",
          "--thread-count=1",
          "--banner=",
          "--error-message=" + PARTIAL_OUTPUT,
          "--dump-exception-on-error=0",
          "--skip-extra-files=1",
          "--file",
          "classes",
          "Output.zip",
        ],
        signal,
      );
    } catch {
      signal?.throwIfAborted();
      throw Error(
        "Vineflower could not read the class within the preview limits.",
      );
    }
    const text = (await readDecompiledClass(directory, signal)).trimEnd();
    if (!text)
      throw Error("Vineflower did not produce Java text for this class.");
    return { mode: request.mode, text, partial: text.includes(PARTIAL_OUTPUT) };
  });
}
