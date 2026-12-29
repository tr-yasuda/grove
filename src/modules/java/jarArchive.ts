import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JarClassEntry } from "./binaryContract.ts";
import { runJavaAnalysis } from "./java.ts";

const MAX_ZIP_ENTRIES = 20_000;
const MAX_CLASS_ENTRY_PATH_LENGTH = 1024;
const MAX_NESTED_CLASSES = 128;
const MAX_STAGED_CLASS_BYTES = 8 * 1024 * 1024;

const inspectArchive = String.raw`
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.jar.Manifest;
import java.util.zip.*;

class GroveJar {
  private static final int MAX_ENTRIES = ${MAX_ZIP_ENTRIES};
  private static final int MAX_NAME_LENGTH = ${MAX_CLASS_ENTRY_PATH_LENGTH};
  private static final int MAX_NESTED = ${MAX_NESTED_CLASSES};
  private static final int MAX_CLASS_BYTES = ${MAX_STAGED_CLASS_BYTES};
  private static final int MAX_MANIFEST_BYTES = 64 * 1024;

  public static void main(String[] args) throws Exception {
    if (args[0].equals("read-source")) {
      try (var zip = new ZipFile("Output.zip", StandardCharsets.UTF_8)) {
        var source = zip.getEntry("Main.java");
        if (source == null) throw new IOException();
        System.out.write(read(zip, source, MAX_CLASS_BYTES));
      }
      return;
    }
    try (var zip = new ZipFile("Input.jar", StandardCharsets.UTF_8)) {
      if (zip.size() > MAX_ENTRIES) throw new IOException();
      var entries = classes(zip);
      switch (args[0]) {
        case "entries" -> list(zip, entries);
        case "bytecode", "source" -> stage(zip, entries, args[1], args[0].equals("source"));
        default -> throw new IOException();
      }
    }
  }

  private static Map<String, ZipEntry> classes(ZipFile zip) throws IOException {
    var selected = new TreeMap<String, ZipEntry>();
    boolean seenManifest = false;
    var entries = zip.entries();
    while (entries.hasMoreElements()) {
      var entry = entries.nextElement();
      var name = entry.getName();
      if (name.equals("META-INF/MANIFEST.MF")) {
        if (seenManifest) throw new IOException();
        seenManifest = true;
      }
      if (entry.isDirectory() || !name.endsWith(".class")) continue;
      if (name.length() > MAX_NAME_LENGTH
          || name.indexOf('\\') >= 0
          || name.chars().anyMatch(c -> c < 32 || c == 127)
          || Arrays.stream(name.split("/", -1))
              .anyMatch(part -> part.isEmpty() || part.equals(".") || part.equals(".."))
          || selected.putIfAbsent(name, entry) != null) throw new IOException();
    }
    return selected;
  }

  private static void list(ZipFile zip, Map<String, ZipEntry> entries) throws IOException {
    var manifestEntry = zip.getEntry("META-INF/MANIFEST.MF");
    boolean multiRelease = false;
    if (manifestEntry != null) {
      var manifest = new Manifest(new ByteArrayInputStream(read(zip, manifestEntry, MAX_MANIFEST_BYTES)));
      multiRelease = "true".equalsIgnoreCase(manifest.getMainAttributes().getValue("Multi-Release"));
    }
    System.out.println(multiRelease ? "multi-release" : "regular");
    for (var name : entries.keySet()) {
      System.out.println(Base64.getEncoder().encodeToString(name.getBytes(StandardCharsets.UTF_8)));
    }
  }

  private static void stage(ZipFile zip, Map<String, ZipEntry> entries, String name, boolean source)
      throws IOException {
    var entry = entries.get(name);
    if (entry == null) throw new IOException();
    int remaining = MAX_CLASS_BYTES - writeClass(zip, entry, "Main.class", MAX_CLASS_BYTES);
    if (!source) return;

    var nestedPrefix = name.substring(0, name.length() - ".class".length()) + "$";
    int nested = 0;
    for (var member : entries.values()) {
      var memberName = member.getName();
      if (!memberName.startsWith(nestedPrefix) || memberName.indexOf('/', nestedPrefix.length()) >= 0) continue;
      if (++nested > MAX_NESTED) throw new IOException();
      remaining -= writeClass(zip, member, "Nested" + nested + ".class", remaining);
    }
  }

  private static int writeClass(ZipFile zip, ZipEntry entry, String file, int maximum) throws IOException {
    var bytes = read(zip, entry, maximum);
    if (bytes.length < 4 || bytes[0] != (byte) 0xca || bytes[1] != (byte) 0xfe
        || bytes[2] != (byte) 0xba || bytes[3] != (byte) 0xbe) throw new IOException();
    Files.write(Path.of("classes", file), bytes, StandardOpenOption.CREATE_NEW);
    return bytes.length;
  }

  private static byte[] read(ZipFile zip, ZipEntry entry, int maximum) throws IOException {
    long size = entry.getSize();
    if (size < 0 || size > maximum) throw new IOException();
    try (var stream = zip.getInputStream(entry)) {
      var bytes = stream.readNBytes((int) size + 1);
      var crc = new CRC32();
      crc.update(bytes);
      if (bytes.length != size || crc.getValue() != entry.getCrc()) throw new IOException();
      return bytes;
    }
  }
}
`;

export async function inspectJar(
  directory: string,
  bytes: Buffer,
  mode: "entries" | "bytecode" | "source",
  signal?: AbortSignal,
  entry?: string,
) {
  await writeFile(join(directory, "Input.jar"), bytes);
  try {
    return await runArchiveReader(
      directory,
      [mode, ...(entry === undefined ? [] : [entry])],
      signal,
    );
  } catch {
    signal?.throwIfAborted();
    throw Error(
      "The JAR or selected entry is invalid or exceeds the preview limits.",
    );
  }
}

async function runArchiveReader(
  directory: string,
  args: string[],
  signal?: AbortSignal,
) {
  await writeFile(join(directory, "GroveJar.java"), inspectArchive);
  return runJavaAnalysis(
    directory,
    ["--source", "17", "GroveJar.java", ...args],
    signal,
  );
}

export async function readDecompiledClass(
  directory: string,
  signal?: AbortSignal,
) {
  try {
    const output = await stat(join(directory, "Output.zip"));
    if (!output.isFile() || output.size > MAX_STAGED_CLASS_BYTES)
      throw Error(
        "The decompiled archive is not a regular file within the size limit.",
      );
    return await runArchiveReader(directory, ["read-source"], signal);
  } catch {
    signal?.throwIfAborted();
    throw Error(
      "Vineflower did not produce readable Java text within the preview limits.",
    );
  }
}

export function readJarEntries(output: string): JarClassEntry[] {
  const [format, ...encodedEntries] = output.trimEnd().split(/\r?\n/u);
  return encodedEntries.map((encoded) => {
    const path = Buffer.from(encoded, "base64").toString("utf8");
    const versionDirectory =
      /^META-INF\/versions\/([1-9][0-9]*)\/.+\.class$/u.exec(path)?.[1];
    const release = Number(versionDirectory);
    return format === "multi-release" &&
      Number.isSafeInteger(release) &&
      release >= 9
      ? { path, release }
      : { path, release: null };
  });
}
