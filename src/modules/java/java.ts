import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { readBytes } from "../../git.ts";

const exec = promisify(execFile);
const JAVA_PROCESS_TIMEOUT_MS = 20_000;
const MAX_JAVA_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_JAVA_FILE_BYTES = 8 * 1024 * 1024;

// Only this constant source is launched. Input.java is passed to javac as data.
const parser = String.raw`
import com.sun.source.util.JavacTask;
import javax.tools.*;
import java.util.*;
import java.nio.charset.StandardCharsets;

class GroveParser {
  public static void main(String[] args) throws Exception {
    var compiler = ToolProvider.getSystemJavaCompiler();
    var diagnostics = new DiagnosticCollector<JavaFileObject>();
    try (var files = compiler.getStandardFileManager(diagnostics, Locale.JAPANESE, StandardCharsets.UTF_8)) {
      var input = files.getJavaFileObjects("Input.java");
      var task = (JavacTask) compiler.getTask(null, files, diagnostics,
          List.of("-proc:none", "-Xmaxerrs", "100"), null, input);
      task.parse();
      for (var d : diagnostics.getDiagnostics()) {
        if (d.getKind() != Diagnostic.Kind.ERROR) continue;
        String message = d.getMessage(Locale.JAPANESE).replaceAll("[\\r\\n\\t]+", " ");
        System.out.println(d.getPosition() + "\t" + message);
      }
    }
  }
}
`;

async function isolated<T>(fn: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "grove-java-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function java(cwd: string, args: string[]) {
  const env = { ...process.env };
  for (const variable of [
    "CLASSPATH",
    "JAVA_TOOL_OPTIONS",
    "JDK_JAVA_OPTIONS",
    "_JAVA_OPTIONS",
  ])
    delete env[variable];
  try {
    const { stdout } = await exec(
      "java",
      ["-Xmx256m", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", ...args],
      {
        cwd,
        env,
        timeout: JAVA_PROCESS_TIMEOUT_MS,
        killSignal: "SIGKILL",
        windowsHide: true,
        maxBuffer: MAX_JAVA_OUTPUT_BYTES,
      },
    );
    return stdout;
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { killed?: boolean };
    if (err.code === "ENOENT")
      throw Error(
        "Java が見つかりません。JDK 17 以降の java を PATH に追加してください。",
      );
    if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw Error("解析結果が 8 MiB を超えました。");
    if (err.killed) throw Error("Java の解析がタイムアウトしました。");
    throw Error(
      `Java の解析に失敗しました。JDK と対象ファイルを確認してください。\n${err.message}`,
    );
  }
}
export async function diagnose(
  text: string,
): Promise<{ line: number; column: number; message: string }[]> {
  if (Buffer.byteLength(text) > MAX_JAVA_FILE_BYTES)
    throw Error("8 MiB を超える Java ファイルは解析できません。");
  return isolated(async (dir) => {
    await writeFile(join(dir, "GroveParser.java"), parser);
    await writeFile(join(dir, "Input.java"), text);
    const output = await java(dir, ["GroveParser.java"]);
    // Monaco uses UTF-16 offsets. javac's visual columns would expand tabs.
    const starts = [0];
    for (const match of text.matchAll(/\r\n?|\n/g))
      starts.push(match.index + match[0].length);
    return output
      .split(/\r?\n/)
      .filter(Boolean)
      .map((row) => {
        const sep = row.indexOf("\t");
        const offset = Number(row.slice(0, sep));
        if (sep < 1 || !Number.isInteger(offset))
          throw Error("Java の診断結果を読み取れませんでした。");
        const pos = Math.max(0, offset);
        let low = 0,
          high = starts.length;
        while (low + 1 < high) {
          const middle = (low + high) >>> 1;
          if (starts[middle] <= pos) low = middle;
          else high = middle;
        }
        return {
          line: low + 1,
          column: pos - starts[low] + 1,
          message: row.slice(sep + 1),
        };
      });
  });
}
export async function bytecode(cwd: string, path: string): Promise<string> {
  if (!path.endsWith(".class"))
    throw Error(".class ファイルを選択してください。");
  const data = await readBytes(cwd, path);
  if (
    data.length > MAX_JAVA_FILE_BYTES ||
    data.length < 4 ||
    data.readUInt32BE(0) !== 0xcafebabe
  )
    throw Error("無効な Java クラスファイルです。");
  return isolated(async (dir) => {
    await writeFile(join(dir, "Input.class"), data);
    // The javap module is available even when the standalone binary isn't on PATH.
    return java(dir, [
      "-m",
      "jdk.jdeps/com.sun.tools.javap.Main",
      "-c",
      "-p",
      "Input.class",
    ]);
  });
}
